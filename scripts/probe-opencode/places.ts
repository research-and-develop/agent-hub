/** Folders and processes: what there is one of per folder, what is shared, what makes a plugin reload, and its child. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundle } from '../bundle.ts';
import type { Question } from './questions.ts';
import { alive, nap, until } from './rig.ts';

/** The Codex probe's logging MCP server: `<log> <behaviour file>`, tools `visible` and `hook`. */
const MCP_SERVER = fileURLToPath(new URL('../probe-codex/probeServer.ts', import.meta.url));

interface McpEntry {
  pid: number;
  ev: string;
  cwd?: string;
  m?: { method?: string; params?: { _meta?: Record<string, unknown> } };
}

/** O1, O3, O14: two sessions in one folder, one in another. */
export const folders: Question = async (open, found) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-mcp-'));
  const [log, behaviour] = [path.join(dir, 'mcp.log'), path.join(dir, 'behaviour.json')];
  writeFileSync(log, '');
  writeFileSync(behaviour, '{}');
  try {
    const rig = await open({
      config: { mcp: { servers: { probe: { type: 'local', command: [process.execPath, MCP_SERVER, log, behaviour], codemode: false } } } },
      script: ({ tools, afterTool }) => {
        const visible = tools.find((t) => t.endsWith('visible'));
        return visible && !afterTool ? { call: visible } : { say: 'ok' };
      },
    });
    const [a, b, c] = [await rig.session(), await rig.session(), await rig.session(rig.work2)];
    for (const id of [a, b, c]) await rig.turn(id, 'go');
    await nap(300);

    const mcp = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as McpEntry);
    const calls = mcp.filter((e) => e.m?.method === 'tools/call');
    const servers = mcp.filter((e) => e.ev === 'start').map((e) => path.basename(e.cwd ?? ''));
    found.is('O1', 'one MCP server process per folder, shared by its sessions', calls.length === 3 && calls[0]?.pid === calls[1]?.pid && calls[0]?.pid !== calls[2]?.pid, servers);
    const named = calls.map((e) => e.m?.params?._meta?.['ai.opencode/sessionID']);
    found.is('O1', 'a call names its session in _meta["ai.opencode/sessionID"]', JSON.stringify(named) === JSON.stringify([a, b, c]), Object.keys(calls[0]?.m?.params?._meta ?? {}));

    const setups = rig.log('setup');
    found.is('O3', 'server plugins run inside the OpenCode server, on Bun', setups.every((e) => e.pid === rig.pid && typeof e.bun === 'string'), `Bun ${String(setups[0]?.bun)}`);
    found.is('O3', 'one plugin instance and one evaluation of the module per folder', setups.length === 2 && new Set(setups.map((e) => e.evaluation)).size === 2 && new Set(setups.map((e) => e.dir)).size === 2);
    found.is('O3', 'globalThis is shared between them', new Set(setups.map((e) => e.sharedBy)).size === 1);

    const first = setups.find((e) => e.dir === rig.work)?.me;
    const foreign = rig.log('event').filter((e) => e.me === first && e.s === c && e.type?.startsWith('session.execution.'));
    found.is('O14', "the first folder's instance also gets the events of a session in the second", foreign.length > 0, `${foreign.length} events`);
    found.is('O14', 'session.execution.* events name no folder', rig.log('event').filter((e) => e.type?.startsWith('session.execution.')).every((e) => e.location === null));
    const steps = rig.log('step').map((e) => [e.s, path.basename(e.dir ?? '')].join(' '));
    found.is('O14', "but a session's hooks run only in the instance of its folder", new Set(steps).size === 3 && steps.every((s) => s.endsWith(s.startsWith(c) ? ' work2' : ' work')));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
};

/** O2 (the server part), O4: a changed config.json, a changed server.js, a folder that goes. */
export const reload: Question = async (open, found) => {
  const rig = await open({ plugin: { v: 1 }, script: () => ({ say: 'ok' }) });
  for (const dir of [rig.work, rig.work2]) await rig.turn(await rig.session(dir), 'go');
  const folder = path.join(rig.config, 'plugins', 'hub-probe');
  found.is('O2', 'plugins/<name>/server.js loads by itself: no package.json, no config entry, no approval', rig.log('setup').length === 2);

  const reloads = async (what: string, change: () => void, version: number) => {
    const n = { setup: rig.log('setup').length, cleanup: rig.log('cleanup').length };
    const t0 = Date.now();
    change();
    await until(`a reload after ${what}`, () => rig.log('setup').length >= n.setup + 2, 10_000).catch(() => undefined);
    const fresh = rig.log('setup').slice(n.setup);
    const gone = rig.log('cleanup').slice(n.cleanup);
    const gaps = fresh.map((e) => e.t - (gone.find((g) => g.dir === e.dir)?.t ?? NaN));
    const right = fresh.length === 2 && gone.length === 2 && fresh.every((e) => (e.config as { v: number }).v === version);
    found.is('O4', `${what} unloads and loads the plugin in every folder`, right, `noticed after ${(fresh[0]?.t ?? NaN) - t0} ms; from unloaded to loaded ${gaps.join(' and ')} ms`);
  };
  await reloads('a changed config.json', () => writeFileSync(path.join(folder, 'config.json'), '{"v":2}'), 2);
  await nap(300);
  await reloads('a changed server.js', () => appendFileSync(path.join(folder, 'server.js'), '\n// changed\n'), 2);
  found.is('O4', 'globalThis survives', new Set(rig.log('setup').map((e) => e.sharedBy)).size === 1);

  await nap(300);
  const cleanups = rig.log('cleanup').length;
  rmSync(folder, { recursive: true });
  const unloaded = await until('the unload', () => rig.log('cleanup').length >= cleanups + 2, 10_000).catch(() => false);
  found.is('O4', 'deleting the folder unloads it', unloaded !== false);
  found.is('O4', 'and a session goes on without it', (await rig.turn(await rig.session(), 'go')) === 'succeeded');
};

/** [working set, private] of a process in MB; null where there is no cheap way to ask. */
function memory(pid: number): [number, number] | null {
  if (process.platform !== 'win32') return null;
  const script = `$p = Get-Process -Id ${pid}; "$([int]($p.WorkingSet64/1MB)) $([int]($p.PrivateMemorySize64/1MB))"`;
  const [ws = 0, own = 0] = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).trim().split(' ').map(Number);
  return [ws, own];
}

/** O5: the hub's own server, built from src/, as a child of the plugin. Asked alone, for its timings. */
export const child: Question = async (open, found) => {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-dist-'));
  try {
    for (const f of await bundle('silent')) writeFileSync(path.join(dist, f.name), f.contents);
    const rig = await open({ plugin: { child: { node: process.execPath, script: path.join(dist, 'mcp.js') } }, script: () => ({ say: 'ok' }) });
    await rig.turn(await rig.session(), 'go');
    const seen = await until('two children', () => rig.log('child')[1] ?? rig.log('child-error')[0]);
    if (seen.error !== undefined) throw new Error(String(seen.error));
    const starts = rig.log('child').map((e) => Number(e.startedMs));
    const medianMs = Number(seen.medianMs);
    found.is('O5', 'a Node child started by the plugin answers `initialize` in under half a second', Math.min(...starts) < 500, `two starts: ${starts.map((ms) => ms.toFixed(0)).join(' and ')} ms`);
    found.is('O5', 'a round trip takes under 2 ms', medianMs < 2, `median of 200: ${medianMs.toFixed(2)} ms`);
    const pid = Number(seen.child);
    const mb = memory(pid);
    if (mb) found.is('O5', 'it has under 50 MB of its own', mb[1] < 50, `working set ${mb[0]} MB, private ${mb[1]} MB`);
    await rig.stop();
    const t0 = Date.now();
    const gone = await until('the child to end', () => !alive(pid), 5_000).catch(() => false);
    found.is('O5', 'it ends when the OpenCode server is killed', gone !== false, `${Date.now() - t0} ms after`);
  } finally {
    rmSync(dist, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
};
