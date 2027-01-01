/** The whole plugin in a fake OpenCode, with the real `mcp.js`. What the real OpenCode makes of it: `scripts/probe-opencode/hub.ts`. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSync } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { TOOL } from '../core/toolNames';
import { createLogger } from '../core/log';
import { FakeOpenCode } from './fakeOpenCode';
import { askHub, type Hub } from './hub';
import { createPlugin } from './plugin';
import { Registry, newShared, type Shared } from './registry';

vi.setConfig({ testTimeout: 30_000 });
/** Long enough on a busy machine. */
const soon = (holds: () => void) => vi.waitFor(holds, { timeout: 15_000, interval: 20 });
const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-plugin-'));
const MCP = path.join(dir, 'mcp.js');
beforeAll(() => {
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  buildSync({ entryPoints: [fileURLToPath(new URL('../mcp/index.ts', import.meta.url))], outfile: MCP, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
});
// Not the sync one: the last processes end only while the event loop runs.
afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));

const [A, B, KID, SIDE] = ['ses_a', 'ses_b', 'ses_kid', 'ses_side'].map((id) => OpenCodeSessionId.parse(id)) as [OpenCodeSessionId, OpenCodeSessionId, OpenCodeSessionId, OpenCodeSessionId];
let n = 0;
let one = '';
let two = '';
let shared: Shared;
let oc: FakeOpenCode;
let logged: string[] = [];
beforeEach(() => {
  const work = path.join(dir, `t${++n}`);
  [one, two] = ['one', 'two'].map((name) => path.join(work, name)) as [string, string];
  for (const git of [one, two].map((d) => path.join(d, '.git'))) {
    for (const sub of ['objects', 'refs']) mkdirSync(path.join(git, sub), { recursive: true });
    writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  }
  vi.stubEnv('AGENT_HUB_DB', path.join(work, 'hub.db'));
  shared = newShared();
  logged = [];
  oc = new FakeOpenCode();
  oc.sessions.set(A, { directory: one }).set(B, { directory: two }).set(KID, { directory: one, parentID: A });
});
afterEach(async () => {
  for (const record of [...shared.records.values()]) {
    const pid = record.child.bridge?.pid;
    new Registry(shared).drop(record);
    if (pid) await soon(() => expect(alive(pid)).toBe(false));
  }
  vi.unstubAllEnvs();
});
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function load(directory = one, config: object = {}) {
  const registry = new Registry(shared);
  const log = createLogger('test', { level: 'debug', sink: (line) => logged.push(line) });
  const loaded = await oc.load(directory, createPlugin({ node: process.execPath, mcp: MCP, wake: true, build: 'b1', ...config }, { registry, log }));
  return { ...loaded, registry };
}
const prompt = (sessionID: string) => oc.run('prompt', { sessionID });
const step = (sessionID: string, first = true) => oc.run('experimental.step', { sessionID, first, messages: [] });
const settled = () => new Promise((r) => setTimeout(r, 30));

describe('what the model gets', () => {
  it('a prompt waits until the hub’s tools are there; the session then joins', async () => {
    const { tools } = await load();
    expect(tools.size).toBe(0);
    await prompt(A);
    expect([...tools.keys()].sort()).toEqual(Object.values(TOOL).sort());
    expect([...tools.values()].every((t) => t.options.codemode === false && t.description.length > 20 && 'properties' in t.input)).toBe(true);
    await soon(() => expect(shared.records.get(A)?.state).toMatchObject({ opened: true, start: 'new' }));
  });

  it('the instructions, wherever it is offered a hub tool, and the same each time', async () => {
    await load();
    await prompt(A);
    const system = async (tools: Record<string, unknown>) => (await oc.run('context', { sessionID: A, system: [], tools })).system;
    const first = await system({ hub_ask: {} });
    expect(first).toEqual([{ type: 'text', text: expect.stringContaining('agent-hub connects the coding agents') as string }]);
    expect(await system({ hub_ask: {} })).toEqual(first);
    expect(await system({ read: {} })).toEqual([]);
  });

  it('a refusal by the hub is a failed call, in the hub’s words', async () => {
    await load();
    await prompt(A);
    await expect(oc.tool(A, 'hub_send', { to: 'nobody', kind: 'notice', body: 'hi' })).rejects.toThrow(/^NOT_FOUND: /);
  });

  it('a hub whose file can’t be used says so itself, not that it is busy', async () => {
    vi.stubEnv('AGENT_HUB_DB', dir); // a folder
    await load();
    await prompt(A);
    await expect(oc.tool(A, 'hub_inbox')).rejects.toThrow(/^(?!agent-hub is busy)[A-Z_]+: /);
  });

  it('a stopped call ends at once, and the process goes on', async () => {
    await load();
    await load(two);
    await prompt(A);
    await oc.tool(B, 'hub_register', { name: 'beta', task: 'x' });
    const stop = new AbortController();
    const asking = oc.tool(A, 'hub_ask', { to: 'beta', body: 'there?', block: '20s' }, stop.signal).catch((e: Error) => e.message);
    setTimeout(() => stop.abort(), 200);
    expect(await asking).toBe('Cancelled.');
    expect(await oc.tool(A, 'hub_inbox')).toContain('messages');
  });
});

describe('subagents and side threads', () => {
  it('act as their parent, but can’t rename it', async () => {
    await load();
    await prompt(A);
    await oc.tool(A, 'hub_register', { name: 'alpha', task: 'x' });
    await oc.tool(KID, 'hub_claim', { target: 'src/a.ts', reason: 'x' });
    expect(JSON.parse(await oc.tool(A, 'hub_who_owns', { target: 'src/a.ts' }))).toMatchObject({ owners: [{ agent: 'alpha' }] });
    await expect(oc.tool(KID, 'hub_register', { name: 'kid', task: 'x' })).rejects.toThrow(/^You are a subagent/);
    expect([...shared.records.keys()]).toEqual([A]);
  });

  it('a subagent in another folder doesn’t take its parent’s session there', async () => {
    oc.sessions.set(KID, { directory: two, parentID: A });
    await load();
    await load(two);
    await prompt(KID);
    await oc.tool(KID, 'hub_inbox');
    expect(shared.records.get(A)?.state.folder).toBe(one);
  });

  it('only the root’s steps are turns; a subagent’s count as work', async () => {
    await load();
    await step(KID);
    expect(shared.records.get(A)?.state).toMatchObject({ busy: [KID], turn: null });
    await step(A);
    const turn = shared.records.get(A)?.state.turn;
    expect(turn).toBeTruthy();
    await step(A, false);
    expect(shared.records.get(A)?.state).toMatchObject({ busy: [KID, A], turn });
  });

  it('a side thread belongs to its main session, a plain fork is an agent of its own', async () => {
    oc.sessions.set(SIDE, { directory: one }).set('ses_fork', { directory: one });
    await load();
    oc.emit('session.forked', SIDE, { parentID: A }, { sideThread: true });
    oc.emit('session.forked', 'ses_fork', { parentID: A });
    await settled();
    await step(SIDE);
    expect([...shared.records.keys()]).toEqual([A]);
    await step('ses_fork');
    expect([...shared.records.keys()]).toEqual([A, 'ses_fork']);
  });
});

describe('events', () => {
  it('never bring a session to the hub, and only its folder’s instance acts on them', async () => {
    const [first, second] = [await load(), await load(two)];
    const applied = [first, second].map(({ registry }) => vi.spyOn(registry, 'apply'));
    oc.emit('session.execution.started', A);
    await settled();
    expect(shared.records.size).toBe(0);

    await step(A);
    await step(B);
    applied.forEach((spy) => spy.mockClear());
    for (const type of ['execution.succeeded', 'compaction.ended', 'revert.staged']) oc.emit(`session.${type}`, B);
    await settled();
    expect(applied.map((spy) => spy.mock.calls.map(([, c]) => c.type))).toEqual([[], ['ended', 'compacted', 'reverted']]);
    expect(shared.records.get(B)?.state).toMatchObject({ busy: [], lastEnd: 'normal', start: 'compact', reverted: true });
    expect(shared.records.get(A)?.state.busy).toEqual([A]);
  });

  it.each(['session.execution.failed', 'session.execution.interrupted'])('%s is no normal end', async (type) => {
    await load();
    await step(A);
    oc.emit(type, A);
    await settled();
    expect(shared.records.get(A)?.state).toMatchObject({ busy: [], lastEnd: 'other' });
  });

  it('a compaction or a revert of a subagent is not its parent’s', async () => {
    await load();
    await step(KID);
    for (const type of ['session.compaction.ended', 'session.revert.staged']) oc.emit(type, KID);
    await settled();
    expect(shared.records.get(A)?.state).toMatchObject({ start: null, reverted: false });
  });

  it('a move takes the session to the other folder’s instance, also when the event was missed', async () => {
    await load();
    await load(two);
    await step(A);
    oc.sessions.set(A, { directory: two });
    oc.emit('session.moved', A, { location: { directory: two } });
    await settled();
    expect(shared.records.get(A)?.state.folder).toBe(two);
    oc.sessions.set(A, { directory: one });
    await step(A);
    expect(shared.records.get(A)?.state.folder).toBe(one);
  });

  it.each(['session.deleted', 'session.archived'])('%s ends the session’s process at once; for a subagent it only ends its work', async (type) => {
    await load();
    await prompt(A);
    await oc.tool(KID, 'hub_inbox');
    await step(A);
    const pid = shared.records.get(A)?.child.bridge?.pid ?? 0;
    oc.emit(type, KID);
    await settled();
    expect(shared.records.get(A)?.state.busy).toEqual([A]);
    oc.emit(type, A);
    await soon(() => expect(alive(pid)).toBe(false));
    expect(shared.records.size).toBe(0);
  });
});

describe('it never hurts OpenCode', () => {
  it('a hub that can’t be started: every hook goes on, without tools, and there is a notice for the user', async () => {
    const mcp = path.join(dir, 'nothing.js');
    const { tools } = await load(one, { mcp });
    await prompt(A);
    await step(A);
    expect((await oc.run('context', { sessionID: A, system: [], tools: {} })).system).toEqual([]);
    for (const event of [{ sessionID: A, tool: 'write', id: 'c', input: {} }]) await oc.run('execute.before', event);
    await oc.run('experimental.idle', { sessionID: A });
    expect(tools.size).toBe(0);
    expect(shared.problem).toContain('Run "hub install opencode" again');
    expect(shared.problem).toContain(mcp);
  });

  it('a hook that fails is logged, never thrown; a session nobody knows is left alone', async () => {
    const { registry } = await load();
    oc.sessions.set('ses_x', { directory: one });
    vi.spyOn(registry, 'rootOf').mockRejectedValueOnce(new Error('boom'));
    await step('ses_x');
    expect(logged.join()).toContain('boom');
    oc.sessions.set('weird', { directory: one });
    await step('weird');
    expect(shared.records.size).toBe(0);
  });

  it('a question to a hub process that starts too slowly is given up, and a later one is answered', async () => {
    const { registry } = await load();
    await step(A);
    const record = shared.records.get(A)!;
    const hub = { registry, instance: [...shared.instances.values()][0]! } as Hub;
    expect(await askHub(hub, record, { event: 'open' }, 0)).toBeNull();
    expect(await askHub(hub, record, { event: 'open' }, 15_000)).toMatchObject({ start: 'resume' });
  });

  it('a config that can’t be read is refused at once: OpenCode shows it', async () => {
    await expect(load(one, { node: 'bin/node' })).rejects.toThrow(/node/);
  });

  it('two folders ask the hub for its tools once', async () => {
    const loaded = [await load(), await load(two)];
    const asked = shared.catalogue?.asked;
    await prompt(A);
    await prompt(B);
    expect(shared.catalogue?.asked).toBe(asked);
    expect(loaded.map((l) => l.tools.size)).toEqual([13, 13]);
  });
});
