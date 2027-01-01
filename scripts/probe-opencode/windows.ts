/**
 * O2, O12, O15, O16, O17: two real windows on OpenCode's own background server.
 * A TUI needs a terminal, and this repo has no library for one: `--windows` names
 * a folder of `node-pty`, which VS Code and its relatives bring along.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Question } from './questions.ts';
import { alive, nap, until, type Rig } from './rig.ts';

interface Terminal {
  pid: number;
  write(text: string): void;
  onData(f: (text: string) => void): void;
}
type Spawn = (file: string, args: string[], options: object) => Terminal;

const WAKE = 'WAKE-TEXT';
const DESCRIPTION = 'agent-hub: 1 question from agent-b';

const service = (rig: Rig, command: string) =>
  new Promise<string>((done) => execFile(rig.exe, ['service', command], { env: rig.env, cwd: rig.work, windowsHide: true, timeout: 10_000 }, (_e, stdout) => done(stdout.trim())));

const kill = (pid: number) => {
  try {
    if (alive(pid)) process.kill(pid);
  } catch {
    // gone meanwhile
  }
};

/** The background server of this rig, from the file it keeps in the rig's own state folder. */
function serverPid(rig: Rig): number | null {
  try {
    return (JSON.parse(readFileSync(path.join(rig.root, 'state', 'opencode', 'service.json'), 'utf8')) as { pid: number }).pid;
  } catch {
    return null;
  }
}

/** Ends the windows, then the server they started: one that is still starting too, as nothing else would end it. */
async function stopAll(rig: Rig, windows: Terminal[]): Promise<void> {
  if (windows.length === 0) return;
  for (const { pid } of windows) kill(pid);
  const pid = await until('the background server', () => serverPid(rig), 8_000).catch(() => null);
  if (pid === null) return;
  await service(rig, 'stop');
  await until('it to end', () => !alive(pid), 5_000).catch(() => kill(pid));
}

export const windows = (library: string | undefined): Question => async (open, found) => {
  if (library === undefined) return found.also('skipped: two real windows need a terminal library; name a folder of node-pty with --windows (see README.md)');
  const { spawn } = createRequire(import.meta.url)(path.resolve(library)) as { spawn: Spawn };
  const rig = await open({ serve: false, plugin: { wakeAfter: { text: WAKE, description: DESCRIPTION, ms: 1_500 } }, script: () => ({ say: 'ok' }) });
  const shown: Terminal[] = [];
  const screens: string[] = [];
  rig.cleanups.push(() => stopAll(rig, shown));
  const window = (args: string[] = []): Terminal => {
    const n = screens.push('') - 1;
    const terminal = spawn(rig.exe, args, { cols: 120, rows: 36, cwd: rig.work, env: rig.env, useConpty: true });
    shown.push(terminal);
    terminal.onData((text) => {
      screens[n] += text;
      // What a real terminal answers to "where is the cursor" and "what are you".
      if (text.includes('\x1b[6n')) terminal.write('\x1b[1;1R');
      if (text.includes('\x1b[c')) terminal.write('\x1b[?62;22c');
    });
    return terminal;
  };
  const plain = (n: number) => (screens[n] ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ' ').replace(/\s+/g, ' ');
  const watches = (pid: number) => rig.log('watch').filter((e) => e.window === pid);

  try {
    const a = window();
    const first = await until('the first window', () => rig.log('window')[0]);
    found.is('O2', 'plugins/<name>/tui.js loads by itself in a window', true);
    await nap(1_500);
    a.write('hello there');
    await nap(300);
    a.write('\r');
    const id = await until('its session', () => rig.log('prompt')[0]?.s);
    const reached = await until('the first call that got through', () => rig.log('watch')[0]);
    const refused = rig.log('window-refused');
    found.is('O16', 'the RPC is unavailable until the folder is loaded', refused.every((e) => String(e.error).includes('unavailable')), `first call got through ${reached.t - first.t} ms after the window's plugin loaded, ${refused.length} refusals${refused[0] ? `: ${String(refused[0].error)}` : ''}`);
    const watched = await until('the open session', () => watches(first.pid).find((e) => (e.sessions as string[]).includes(id)));
    found.is('O15', "the window part sees the session shown, and its server part gets it over RPC", watched.pid !== first.pid);

    await until('the wake', () => rig.turns().find((r) => r.users.some((u) => u.includes(WAKE))));
    await until('its line in the window', () => plain(0).includes(DESCRIPTION), 5_000).catch(() => undefined);
    found.is('O12', 'session.synthetic called in the plugin starts a turn in a session open in a window', true);
    found.is('O12', "the window shows the message's description, never its text", plain(0).includes(DESCRIPTION) && !plain(0).includes(WAKE), /.{0,4}agent-hub: 1 question from agent-b/.exec(plain(0))?.[0]);

    window(['-s', id]);
    const second = await until('the second window', () => rig.log('window')[1]);
    await until('its call', () => watches(second.pid).find((e) => (e.sessions as string[]).includes(id)));
    const over = (pid: number) => rig.log('watch-over').filter((e) => e.window === pid).at(-1);
    const noticed = async (pid: number, close: () => void | Promise<void>) => {
      await close();
      const t0 = Date.now();
      const entry = await until('the signal', () => (over(pid)?.t ?? 0) >= t0 - 1_000 && over(pid), 8_000).catch(() => null);
      return entry ? Math.max(0, entry.t - t0) : null;
    };
    const killed = await noticed(second.pid, () => void process.kill(second.pid));
    found.is('O15', 'the server part notices that a window was killed', killed !== null, `${killed} ms after`);
    const closed = await noticed(first.pid, async () => {
      a.write('\x03');
      await nap(300);
      a.write('\x03');
    });
    found.is('O15', 'and a normal close', closed !== null, `${closed} ms after`);
    await nap(2_000);
    const server = reached.pid;
    found.is('O17', 'the background server keeps running after the last window closed', alive(server) && !alive(first.pid), (await service(rig, 'status')).replace(/\s+/g, ' ').slice(0, 80));
  } catch (e) {
    found.also(`the first window's last output: ${plain(0).slice(-300)}`);
    throw e;
  }
};
