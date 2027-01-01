/**
 * The plugin's sessions and their hub processes, with the real `mcp.js`: what survives a
 * reload, an update, a move, a hang and a crash. OpenCode itself is a fake here; the real one
 * is asked in `scripts/probe-opencode/hub.ts`.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { buildSync } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { AbsolutePath, NodeCommand, PromptId } from '../core/schemas';
import type { SessionFacts } from './opencode';
import { Registry, newShared, type Instance, type SessionRecord, type Shared } from './registry';

const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-plugin-'));
const MCP = path.join(dir, 'mcp.js');
/**
 * Talks like the hub, but answers only `open`, and a cancelled `wait` with a wake, as if the two had crossed.
 * Under another name: `refuses` fails the handshake and `silent` never answers it, both without ending; `unusable`
 * answers every hook with nothing, as the hub does when its file can't be used; `waitless` does that to a `wait`.
 */
const FAKE = path.join(dir, 'fake.mjs');
const fake = (mode: 'refuses' | 'silent' | 'unusable' | 'waitless') => path.join(dir, `${mode}.mjs`);
const FAKE_LOG = path.join(dir, 'fake.log');
beforeAll(() => {
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  buildSync({ entryPoints: [fileURLToPath(new URL('../mcp/index.ts', import.meta.url))], outfile: MCP, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  const receipt = { ids: [], at: 1, heldFrom: 0, heldTo: 1 };
  const script = `import { appendFileSync } from 'node:fs'; import { createInterface } from 'node:readline';
     const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
     const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
     const mode = process.argv[1].split(/[\\\\/]/).pop().split('.')[0];
     const waits = new Set();
     createInterface({ input: process.stdin }).on('line', (line) => {
       const { id, method, params } = JSON.parse(line);
       if (method === 'initialize' && mode === 'silent') return;
       if (method === 'initialize' && mode === 'refuses') return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: 1, message: 'no' } }) + '\\n');
       if (method === 'initialize') return say(id, { instructions: 'fake' });
       if (method === 'notifications/cancelled') return waits.has(params.requestId) && say(params.requestId, text({ kind: 'wake', note: { text: 'x', description: 'x' }, receipt: ${JSON.stringify(receipt)} }));
       if (method !== 'tools/call') return;
       appendFileSync(${JSON.stringify(FAKE_LOG)}, JSON.stringify(params.arguments) + '\\n');
       if (params.name !== 'opencode_hook') return say(id, { content: [{ type: 'text', text: 'SCHEMA_TOO_NEW: update' }], isError: true });
       if (mode === 'unusable' || (mode === 'waitless' && params.arguments.event === 'wait')) return say(id, { content: [] });
       if (params.arguments.event === 'wait') waits.add(id);
       if (params.arguments.event === 'open') say(id, text({ start: 'new', floor: 0 }));
       if (params.arguments.event === 'unwake') say(id, { content: [] });
     }).on('close', () => process.exit(0));`;
  for (const name of ['fake', 'refuses', 'silent', 'unusable', 'waitless']) writeFileSync(path.join(dir, `${name}.mjs`), script);
});
// Not the sync one: the last processes end only while the event loop runs.
afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));

const A = OpenCodeSessionId.parse('ses_a');
const B = OpenCodeSessionId.parse('ses_b');
const KID = OpenCodeSessionId.parse('ses_kid');
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

let n = 0;
let work = '';
let shared: Shared;
let facts: Map<string, Partial<SessionFacts>>;
beforeEach(() => {
  work = path.join(dir, `t${++n}`);
  for (const git of ['one', 'two'].map((name) => path.join(work, name, '.git'))) {
    for (const sub of ['objects', 'refs']) mkdirSync(path.join(git, sub), { recursive: true });
    writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  }
  vi.stubEnv('AGENT_HUB_DB', path.join(work, 'hub.db'));
  writeFileSync(FAKE_LOG, '');
  shared = newShared();
  facts = new Map();
});
afterEach(async () => {
  const records = [...shared.records.values()];
  const pids = records.map((r) => r.child.bridge?.pid).filter((p) => p !== undefined);
  for (const r of records) new Registry(shared).drop(r);
  for (const pid of pids) await gone(pid);
  vi.unstubAllEnvs();
});
vi.setConfig({ testTimeout: 30_000 });
/** Long enough on a busy machine. */
const soon = (holds: () => void) => vi.waitFor(holds, { timeout: 15_000, interval: 20 });
const gone = (pid: number) => soon(() => expect(alive(pid)).toBe(false));

const folder = (name: string) => AbsolutePath.parse(path.join(work, name));
/** One evaluation of the plugin in a folder. */
function plugin(name: string, over: Partial<Instance> = {}, timing: ConstructorParameters<typeof Registry>[1] = {}) {
  const registry = new Registry(shared, timing);
  const at = folder(name);
  const instance: Instance = {
    build: 'b1', folder: at, node: NodeCommand.parse(process.execPath), mcp: MCP, version: '2.7.0', wake: true,
    facts: async (id) => ({ parentID: null, folder: at, executing: false, failed: false, reverted: false, ...facts.get(id) }),
    deliver: async () => false,
    ...over,
  };
  const loading = registry.load(instance);
  const open = (id = A) => registry.open(id, at);
  const tool = async (r: SessionRecord, tool: string, args = {}) => (await registry.bridge(r, instance)).tool(r.id, tool, args);
  return { registry, instance, loading, open, tool, unload: () => registry.unload(instance) };
}
type Loaded = ReturnType<typeof plugin>;
/** A session with a name and a claim, at work. */
async function named(p: Loaded, id = A, name = 'alpha', file = 'src/a.ts') {
  const r = p.open(id);
  p.registry.apply(r, { type: 'executing', session: id });
  expect((await p.tool(r, 'hub_register', { name, task: 'x' })).isError).toBe(false);
  expect((await p.tool(r, 'hub_claim', { target: file, reason: 'x' })).isError).toBe(false);
  return { r, pid: r.child.bridge?.pid ?? 0 };
}
function query(sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(path.join(work, 'hub.db'), { readOnly: true });
  try {
    return db.prepare(sql).all().map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}
const live = () => query('SELECT name, pid, project FROM agents WHERE ended_at IS NULL ORDER BY name');
const claimed = () => query('SELECT a.name FROM claims c JOIN agents a ON a.session_id = c.session_id WHERE c.released_at IS NULL ORDER BY 1').map((r) => r.name);
const heard = () => readFileSync(FAKE_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { event: string });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a process per session', () => {
  it('two sessions in one folder are two agents', async () => {
    const p = plugin('one');
    const [a, b] = await Promise.all([named(p), named(p, B, 'beta', 'src/b.ts')]);
    expect(live()).toMatchObject([{ name: 'alpha', pid: a.pid }, { name: 'beta', pid: b.pid }]);
    expect(a.pid).not.toBe(b.pid);
  });

  it('a name set for a terminal isn’t given to every session', async () => {
    vi.stubEnv('AGENT_HUB_NAME', 'fixed');
    const p = plugin('one');
    await p.registry.bridge(p.open(), p.instance);
    expect(live()).toMatchObject([{ name: 'one-1' }]);
  });

  it('two instances that ask at once get one process', async () => {
    const [one, two] = [plugin('one'), plugin('two')];
    const r = one.open();
    expect(two.open()).toBe(r);
    const [x, y] = await Promise.all([one.registry.bridge(r, one.instance), two.registry.bridge(r, two.instance)]);
    expect(x).toBe(y);
    expect(live()).toHaveLength(1);
  });

  it('a subagent is its parent: the root is found through its parents, asked once', async () => {
    const asked = vi.fn(async (id: string) => ({ parentID: id === KID ? A : null, folder: folder('one'), executing: false, failed: false, reverted: false }));
    const p = plugin('one', { facts: asked });
    expect([await p.registry.rootOf(KID, p.instance), await p.registry.rootOf(KID, p.instance)]).toEqual([A, A]);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('a side thread that was taken for an agent of its own loses that once it is known', async () => {
    const p = plugin('one');
    const { pid } = await named(p, KID, 'aside');
    p.registry.learn(KID, A);
    await gone(pid);
    expect(shared.records.size).toBe(0);
    expect(live()).toEqual([]);
  });
});

describe('what ends a process', () => {
  const short = { graceMs: 250 };
  it('a closed session leaves after the grace, and its claims are released', async () => {
    const p = plugin('one', {}, short);
    const { r, pid } = await named(p);
    p.registry.apply(r, { type: 'ended', session: A, how: 'normal' });
    expect(claimed()).toEqual(['alpha']);
    await gone(pid);
    expect([live(), claimed(), shared.records.size]).toEqual([[], [], 0]);
  });

  it('while a subagent works it stays, with its claims', async () => {
    const p = plugin('one', {}, short);
    const { r, pid } = await named(p);
    p.registry.apply(r, { type: 'executing', session: KID });
    p.registry.apply(r, { type: 'ended', session: A, how: 'normal' });
    await pause(450);
    expect([alive(pid), claimed()]).toEqual([true, ['alpha']]);
    p.registry.apply(r, { type: 'ended', session: KID, how: 'normal' });
    await gone(pid);
  });

  it('a folder’s unload starts the grace of its own sessions only', async () => {
    const [one, two] = [plugin('one', {}, short), plugin('two', {}, short)];
    const [a, b] = await Promise.all([named(one), named(two, B, 'beta')]);
    one.unload();
    await gone(a.pid);
    expect([alive(b.pid), claimed()]).toEqual([true, ['beta']]);
  });
});

describe('a reload', () => {
  it('keeps the process, the name and the claims', async () => {
    const old = plugin('one', {}, { graceMs: 200 });
    const { r, pid } = await named(old);
    facts.set(A, { executing: true });
    old.unload();
    const fresh = plugin('one', { wake: false }, { graceMs: 200 });
    await fresh.loading;
    await pause(350);
    expect(fresh.open()).toBe(r);
    expect(live()).toMatchObject([{ name: 'alpha', pid }]);
    expect(claimed()).toEqual(['alpha']);
  });

  it('also when the new one is loaded before the old one is gone', async () => {
    const old = plugin('one', {}, { graceMs: 100 });
    const { pid } = await named(old);
    facts.set(A, { executing: true });
    const fresh = plugin('one', {}, { graceMs: 100 });
    old.unload();
    await fresh.loading;
    await pause(250);
    expect(alive(pid)).toBe(true);
  });

  it('learns what ended while nobody listened', async () => {
    const old = plugin('one');
    const { r } = await named(old);
    old.unload();
    facts.set(A, { executing: false, failed: true, reverted: true });
    await plugin('one').loading;
    expect(r.state).toMatchObject({ busy: [], lastEnd: 'other', reverted: true });
  });

  it('takes over a session that moved here while neither folder had the plugin', async () => {
    const old = plugin('one');
    const { r, pid } = await named(old);
    old.unload();
    facts.set(A, { folder: folder('two'), executing: true });
    await plugin('two').loading;
    await gone(pid);
    expect(r.state.folder).toBe(folder('two'));
    expect(live()).toMatchObject([{ name: 'alpha', project: expect.stringMatching(/two.\.git$/) as string }]);
  });
});

describe('a replacement', () => {
  it('a new build takes name and claims over, and the old process ends after its running call', async () => {
    const old = plugin('one');
    const [{ r, pid }, other] = await Promise.all([named(old), named(old, B, 'beta', 'src/b.ts')]);
    const asking = old.tool(r, 'hub_ask', { to: 'beta', body: 'Still there?', block: '8s' });
    await soon(() => expect(query('SELECT id FROM messages')).toHaveLength(1));
    facts.set(A, { executing: true }).set(B, { executing: true });
    old.unload();
    const fresh = plugin('one', { build: 'b2' });
    await fresh.loading;
    await soon(() => expect(live().map((a) => a.pid)).not.toContain(pid));
    expect(alive(pid)).toBe(true);
    expect(claimed()).toEqual(['alpha', 'beta']);

    expect(await fresh.tool(other.r, 'hub_reply', { to: query('SELECT id FROM messages')[0]?.id, body: 'yes' })).toMatchObject({ isError: false });
    expect((await asking).text).toContain('"answered"');
    await gone(pid);
    expect(live()).toMatchObject([{ name: 'alpha' }, { name: 'beta' }]);
    expect(claimed()).toEqual(['alpha', 'beta']);
  });

  it('a new build that doesn’t start leaves the old process at work', async () => {
    const old = plugin('one');
    const { r, pid } = await named(old);
    facts.set(A, { executing: true });
    old.unload();
    const fresh = plugin('one', { build: 'b2', mcp: path.join(dir, 'nothing.js') });
    await fresh.loading;
    expect((await fresh.tool(r, 'hub_inbox')).isError).toBe(false);
    expect(live()).toMatchObject([{ name: 'alpha', pid }]);
  });

  it('a session that moves gets a process in its new folder, and keeps its name', async () => {
    const [one] = [plugin('one'), plugin('two')];
    const { r, pid } = await named(one);
    one.registry.apply(r, { type: 'moved', folder: folder('two') });
    await gone(pid);
    expect(live()).toMatchObject([{ name: 'alpha', project: expect.stringMatching(/two.\.git$/) as string }]);
  });
});

describe('a process that fails', () => {
  it('killed: a tool call gets an error, a hook nothing, and the next one has a new process under the same name', async () => {
    const p = plugin('one');
    const { r, pid } = await named(p);
    await named(p, B, 'beta', 'src/b.ts');
    const bridge = r.child.bridge;
    const asking = p.tool(r, 'hub_ask', { to: 'beta', body: 'Still there?', block: '8s' }).catch((e: Error) => e.message);
    const waiting = bridge?.hook(r.id, { event: 'wait', held: false });
    await soon(() => expect(query('SELECT id FROM messages')).toHaveLength(1));
    process.kill(pid);
    expect(await asking).toMatch(/^agent-hub's process stopped/);
    expect(await waiting).toBeNull();
    expect((await p.tool(r, 'hub_inbox')).isError).toBe(false);
    expect(r.child.bridge?.pid).not.toBe(pid);
    expect(live()).toMatchObject([{ name: 'alpha' }, { name: 'beta' }]);
  });

  it('hung: three missed deadlines in a row, then another takes its place', async () => {
    const p = plugin('one', { mcp: FAKE }, { hookMs: 300, lateMs: 150 });
    const r = p.open();
    p.registry.apply(r, { type: 'executing', session: A });
    const bridge = await p.registry.bridge(r, p.instance);
    const step = () => bridge.hook(r.id, { event: 'step', turn: PromptId.parse('t1') });
    expect([await step(), await step()]).toEqual([null, null]);
    expect(r.child.bridge).toBe(bridge);
    expect(await step()).toBeNull();
    const next = await p.registry.bridge(r, p.instance);
    expect(next.pid).not.toBe(bridge.pid);
    await gone(bridge.pid ?? 0);
  });

  it('a hook call that waited too long for the start isn’t sent', async () => {
    const p = plugin('one', { mcp: FAKE });
    const r = p.open();
    const bridge = await p.registry.bridge(r, p.instance);
    expect(await bridge.hook(r.id, { event: 'step', turn: PromptId.parse('t1') }, { since: performance.now() - 2_600 })).toBeNull();
    expect(heard().map((c) => c.event)).toEqual(['open']);
  });

  it('that never starts is tried a few times, and not for ever', async () => {
    const p = plugin('one', { mcp: path.join(dir, 'nothing.js') });
    const r = p.open();
    for (let i = 0; i < 4; i++) await expect(p.registry.bridge(r, p.instance)).rejects.toThrow(/^agent-hub's process stopped/);
    await expect(p.registry.bridge(r, p.instance)).rejects.toThrow('stopped 4 times within a few minutes');
  });
});

describe('it never spins: OpenCode would stand still', () => {
  /** Counts the starts of a session that is at work, for a while. */
  async function starts(mcp: string, timing: ConstructorParameters<typeof Registry>[1]) {
    const p = plugin('one', { mcp }, timing);
    const r = p.open();
    const get = vi.spyOn(r.child, 'get');
    p.registry.apply(r, { type: 'executing', session: A });
    await pause(1_200);
    return get.mock.calls.length;
  }
  it.each<[string, string, ConstructorParameters<typeof Registry>[1]]>([
    ['a process that fails the handshake, but goes on running', fake('refuses'), {}],
    ['one that never answers it', fake('silent'), { startMs: 200 }],
    ['a hub whose file can’t be used', fake('unusable'), { openPauseMs: 1 }],
    ['an mcp.js that isn’t there', path.join(dir, 'nothing.js'), {}],
  ])('%s', async (_name, mcp, timing) => {
    const started = await starts(mcp, timing);
    expect(started).toBeGreaterThan(0);
    expect(started).toBeLessThanOrEqual(3);
  });

  it('a session closed while a start waits for another starts nothing any more', async () => {
    const p = plugin('one', { mcp: FAKE });
    const r = p.open();
    const spec = { ...p.instance };
    const first = r.child.get(spec).catch(() => null);
    const second = r.child.get({ ...spec, build: 'b2' });
    p.registry.drop(r);
    await expect(second).rejects.toThrow('closed');
    await first;
    expect(heard()).toEqual([]);
  });
});

describe('the wait', () => {
  it('that ends without an answer is asked again after a while', async () => {
    const p = plugin('one', { mcp: fake('waitless') }, { waitRetryMs: 100 });
    p.registry.apply(p.open(), { type: 'watched', window: 'w1' });
    await soon(() => expect(heard().filter((c) => c.event === 'wait').length).toBeGreaterThan(2));
  });

  it('is pending while the session is open and idle, and a wake that crossed its cancel is given back', async () => {
    const p = plugin('one', { mcp: FAKE });
    const r = p.open();
    p.registry.apply(r, { type: 'watched', window: 'w1' });
    await soon(() => expect(heard().map((c) => c.event)).toEqual(['open', 'wait']));
    p.registry.apply(r, { type: 'watched', window: 'w2' });
    expect(heard().length).toBe(2);
    p.registry.apply(r, { type: 'executing', session: A });
    await soon(() => expect(heard()).toMatchObject([{ event: 'open' }, { event: 'wait', held: true, floor: 0 }, { event: 'unwake', receipt: { heldTo: 1 } }]));
  });
});
