/** The hub's own plugin, built from src/, in the real OpenCode: what the plan's tasks P1 and P2 promise. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { bundle } from '../bundle.ts';
import { textOf } from './fakeModel.ts';
import type { Question } from './questions.ts';
import { alive, nap, until, type Rig, type ServerEvent } from './rig.ts';

interface Agent {
  session_id: string;
  name: string;
  harness: string;
  harness_version: string;
  pid: number;
  project: string | null;
  live: number;
}

/** The built hub: `mcp.js`, and the plugin folder as `hub install opencode` will write it. */
async function built(): Promise<{ dir: string; mcp: string; plugin: string }> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-dist-'));
  const plugin = path.join(dir, 'plugin');
  mkdirSync(plugin);
  const names: Record<string, string> = { 'mcp.js': path.join(dir, 'mcp.js'), 'opencode-server.js': path.join(plugin, 'server.js'), 'opencode-tui.js': path.join(plugin, 'tui.js') };
  for (const f of await bundle('silent')) if (names[f.name]) writeFileSync(names[f.name]!, f.contents);
  return { dir, mcp: path.join(dir, 'mcp.js'), plugin };
}

function agents(rig: Rig): Agent[] {
  const db = new DatabaseSync(path.join(rig.root, 'hub.db'), { readOnly: true });
  try {
    return db.prepare('SELECT session_id, name, harness, harness_version, pid, project, ended_at IS NULL AS live FROM agents ORDER BY started_at, rowid').all() as unknown as Agent[];
  } finally {
    db.close();
  }
}
const claims = (rig: Rig) => {
  const db = new DatabaseSync(path.join(rig.root, 'hub.db'), { readOnly: true });
  try {
    return db.prepare('SELECT a.name FROM claims c JOIN agents a ON a.session_id = c.session_id WHERE c.released_at IS NULL ORDER BY a.name').all().map((r) => String(r.name));
  } finally {
    db.close();
  }
};
const toolAnswers = (rig: Rig) => rig.turns().flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => textOf(m.content)));

export const hub: Question = async (open, found) => {
  const { dir, mcp, plugin } = await built();
  const config = (build: string, over = {}) => ({ node: process.execPath, mcp, wake: true, build, ...over });
  try {
    const rig = await open({
      plugin: null,
      script: ({ tools, users, afterTool }) => {
        const last = users.at(-1) ?? '';
        if (!tools.length) return { say: 'a title' };
        if (afterTool) return { say: 'ok' };
        if (users.some((u) => u.includes('CHILD-CLAIM'))) return { call: 'hub_claim', args: { target: 'src/child.ts', reason: 'child' } };
        if (users.some((u) => u.includes('CHILD-NAME'))) return { call: 'hub_register', args: { name: 'kid', task: 'x' } };
        if (last.includes('spawn')) return { call: 'subagent', args: { agent: 'general', description: 'a task', prompt: last.includes('claim') ? 'CHILD-CLAIM' : 'CHILD-NAME' } };
        const name = /name (\S+)/.exec(last)?.[1];
        if (name) return { call: 'hub_register', args: { name, task: 'probing' } };
        return last.includes('claim') ? { call: 'hub_claim', args: { target: 'src/a.ts', reason: 'x' } } : { say: 'ok' };
      },
    });
    const folder = rig.install('agent-hub', plugin, config('one'));
    await nap(300);
    const a = await rig.session();
    await rig.turn(a, 'hello');
    const first = rig.turns()[0];
    const offered = first?.tools.filter((t) => t.startsWith('hub_')) ?? [];
    found.is('P2', "the first request of the first turn offers the hub's tools under their own names", offered.length === 13 && !first?.tools.includes('opencode_hook'), `${offered.length} tools`);
    found.is('P2', "and the hub's instructions are in its system prompt, once", JSON.stringify(first?.messages).split('agent-hub connects the coding agents').length === 2);
    const [me] = agents(rig);
    found.is('P2', 'the session is on the hub without having called anything', me?.live === 1 && me.harness === 'opencode', me && { name: me.name, version: me.harness_version });

    await rig.turn(a, 'name alpha');
    await rig.turn(a, 'claim');
    const b = await rig.session();
    await rig.turn(b, 'name beta');
    const two = agents(rig);
    found.is('P1', 'two sessions in one folder are two agents with a process each', two.map((x) => x.name).join() === 'alpha,beta' && two[0]?.pid !== two[1]?.pid, two.map((x) => x.name));

    const kid = async (text: string) => {
      const seen = rig.events.length;
      await rig.turn(a, text);
      const child = await until('the subagent', () => rig.events.slice(seen).find((e: ServerEvent) => e.type === 'session.created')?.data.sessionID);
      await until('its end', () => rig.ends(child)[0]);
      await nap(200);
    };
    await kid('spawn claim');
    found.is('P2', "a subagent's claim is its parent's", claims(rig).join() === 'alpha,alpha' && agents(rig).length === 2, claims(rig));
    await kid('spawn name');
    found.is('P2', 'and it can’t rename the session', agents(rig)[0]?.name === 'alpha' && toolAnswers(rig).some((t) => t.includes('You are a subagent')));

    const before = agents(rig);
    const t0 = Date.now();
    writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config('one', { wake: false })));
    await nap(700);
    await rig.turn(a, 'hello');
    found.is('P1', 'after a reload the session keeps its process, name and claims', agents(rig)[0]?.pid === before[0]?.pid && claims(rig).length === 2);
    writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config('two')));
    await nap(700);
    await rig.turn(a, 'hello');
    const moved = await until('the new process', () => agents(rig).find((x) => x.name === 'alpha' && x.pid !== before[0]?.pid)).catch(() => null);
    await until('the old one to end', () => !alive(before[0]?.pid ?? 0), 5_000).catch(() => undefined);
    found.is('P1', 'a new build takes the session over with its name and claims, and the old process ends', moved?.live === 1 && claims(rig).join() === 'alpha,alpha' && !alive(before[0]?.pid ?? 0), `${Date.now() - t0} ms for both`);

    await rig.api('POST', `/api/session/${a}/move`, { directory: rig.work2 });
    await rig.turn(a, 'hello');
    const there = await until('a process in the new folder', () => agents(rig).find((x) => x.name === 'alpha' && /work2.\.git$/.test(x.project ?? ''))).catch(() => null);
    found.is('P1', 'a moved session keeps its name, and the hub sees it in its new repo', there?.live === 1 && agents(rig).length === 2);
    await rig.api('DELETE', `/api/session/${a}`);
    const left = await until('it to leave', () => agents(rig).find((x) => x.name === 'alpha')?.live === 0, 5_000).catch(() => false);
    found.is('P2', 'a deleted session leaves at once; the others stay', left === true && agents(rig).find((x) => x.name === 'beta')?.live === 1);

    const broken = await open({ plugin: null, script: () => ({ say: 'ok' }) });
    broken.install('agent-hub', plugin, config('one', { mcp: path.join(dir, 'nothing.js') }));
    await nap(300);
    const t1 = Date.now();
    const end = await broken.turn(await broken.session(), 'hello');
    found.is('P2', 'with a hub that can’t be started a turn goes on without the tools', end === 'succeeded' && !broken.turns()[0]?.tools.some((t) => t.startsWith('hub_')), `${Date.now() - t1} ms`);

    await rig.stop();
    const pids = agents(rig).map((x) => x.pid);
    await until('the processes to end', () => pids.every((p) => !alive(p)), 5_000).catch(() => undefined);
    found.is('P1', 'no hub process outlives the OpenCode server', pids.every((p) => !alive(p)));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
};
