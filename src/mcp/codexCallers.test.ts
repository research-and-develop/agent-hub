/**
 * Codex from 0.179.0: every call names its thread, so a server process learns
 * from its first call whether it serves a session's own thread (it owns the
 * row, under the thread's id) or a subagent (it borrows the root's row). The
 * calls' `_meta` is what a real Codex sent (`scripts/probe-codex/`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { heartbeat } from '../core/agents/heartbeat';
import { STALE_AFTER_MS, sweepDeadSessions } from '../core/agents/liveness';
import type { HubContext } from '../core/context';
import { newSessionId } from '../core/schemas';
import { sharedHub, type TestContextOptions } from '../core/testContext';
import { CODEX_HOOK } from './codexHook';
import { startSessionRuntime } from './runtime';
import { connectTestClient } from './testClient';
import { TOOLS } from './tools';

const FIXTURES = path.join(import.meta.dirname, '../adapters/codex/fixtures/0.179.0');
const fixture = (name: string) => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));
const CLIENT = fixture('initialize').clientInfo as { name: string; version: string };
const ROOT_META = fixture('model-call')._meta as Record<string, unknown>;
const SUB_META = fixture('subagent.model-call')._meta as Record<string, unknown>;
const ROOT = String(ROOT_META.threadId);

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

const process_ = (opts: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) =>
  hub.agent({ defaultNames: true, project: 'D:\\dev\\x', isPidAlive: (p) => !dead.has(p), ...opts });

async function codex(meta: Record<string, unknown> | undefined, ctx = process_(), clientInfo = CLIENT) {
  const client = await connectTestClient(ctx, clientInfo);
  const call = async (name: string, args: Record<string, unknown> = {}, as = meta) => {
    const result = await client.callTool(name, args, as);
    const text = result.content[0]?.text ?? '';
    return { isError: result.isError === true, text, data: result.isError ? null : JSON.parse(text || 'null') };
  };
  return { ctx, client, call };
}
const rows = (ctx: HubContext) =>
  ctx
    .db()
    .prepare('SELECT session_id, name, name_auto, task, kind, pid, heartbeat_at, ended_at IS NULL AS live FROM agents ORDER BY started_at, name')
    .all()
    .map((r) => ({ ...r }) as Record<string, unknown>);
const register = { name: 'api', task: 'the api' };
const claim = { target: 'src/a.ts', reason: 'x' };

describe('which clients this is for', () => {
  const plain = TOOLS.map((t) => t.name);
  it.each([
    ['Claude Code', { name: 'claude-code', version: '2.1.357' }, plain, 1],
    ['a client nobody knows', { name: 'whoever', version: '9.9.9' }, plain, 1],
    ['Codex before 0.179.0', { ...CLIENT, version: '0.178.9' }, plain, 1],
    ['a Codex without a readable version', { ...CLIENT, version: 'dev' }, plain, 1],
    ['Codex 0.179.0', CLIENT, [...plain, CODEX_HOOK], 0],
    ['a later Codex', { ...CLIENT, version: '0.180.0' }, [...plain, CODEX_HOOK], 0],
  ])('%s: its tools, and whether it joins at the handshake', async (_name, client, tools, joined) => {
    const c = await codex(undefined, process_(), client);
    expect((await c.client.listTools()).map((t) => t.name)).toEqual(tools);
    expect(rows(c.ctx)).toHaveLength(joined);
  });

  it('the hook tool is hidden from the model, says nothing to a hook, and is no use to a model', async () => {
    const c = await codex(undefined);
    expect((await c.client.listTools()).find((t) => t.name === CODEX_HOOK)?._meta).toEqual({ ui: { visibility: ['app'] } });
    const start = fixture('session-start');
    expect(await c.client.callTool(CODEX_HOOK, start.arguments, start._meta)).toEqual({ content: [] });
    const byModel = await c.client.callTool(CODEX_HOOK, {}, ROOT_META);
    expect(byModel.isError).toBeUndefined();
    expect(byModel.content[0]?.text).toMatch(/for the agent-hub hooks only/);
  });

  it('for other clients the hook tool does not exist', async () => {
    const c = await codex(undefined, process_(), { name: 'claude-code', version: '2.1.357' });
    expect(await c.client.request('tools/call', { name: CODEX_HOOK, arguments: {} })).toMatchObject({ error: { code: -32602 } });
  });
});

describe('a thread’s own process', () => {
  it('joins at its first call, whatever that is, under the thread’s id', async () => {
    const c = await codex(ROOT_META);
    expect(rows(c.ctx)).toEqual([]);
    expect((await c.call('hub_list_agents')).data.agents).toMatchObject([{ name: 'x-1', you: true, kind: 'codex' }]);
    expect(rows(c.ctx)).toMatchObject([{ session_id: ROOT, name: 'x-1', name_auto: 1, pid: c.ctx.pid, live: 1 }]);
  });

  it('two threads are two agents', async () => {
    const other = newSessionId();
    const a = await codex(ROOT_META);
    const b = await codex({ threadId: other, sessionId: other, callId: 'c1' });
    await a.call('hub_inbox');
    await b.call('hub_inbox');
    expect(rows(a.ctx).map((r) => r.session_id).sort()).toEqual([ROOT, other].sort());
  });

  it.each([
    ['no _meta', undefined],
    ['no threadId', { sessionId: ROOT }],
    ['a thread but not its root: it could be a subagent', { threadId: ROOT, callId: 'x' }],
  ])('a call that does not say whose it is creates no agent: %s', async (_name, meta) => {
    const c = await codex(meta);
    for (const [tool, args] of [['hub_claim', claim], ['hub_register', register]] as const) {
      const r = await c.call(tool, args);
      expect(r.text).toMatch(/^NOT_REGISTERED: Codex did not say which thread/);
    }
    expect((await c.call('hub_list_agents')).isError).toBe(false);
    expect(rows(c.ctx)).toEqual([]);
  });

  it('once the process knows its thread, a call without _meta is still its own', async () => {
    const c = await codex(ROOT_META);
    await c.call('hub_register', register);
    expect((await c.call('hub_claim', claim, {})).isError).toBe(false);
  });

  it('a call from another thread is refused, never mixed in', async () => {
    const c = await codex(ROOT_META);
    await c.call('hub_register', register);
    const id = newSessionId();
    expect((await c.call('hub_claim', claim, { threadId: id, sessionId: id })).text).toMatch(/^INVALID_INPUT: .*already serves another thread/);
    expect(rows(c.ctx)).toHaveLength(1);
  });

  it('AGENT_HUB_AUTO_REGISTER=0: it joins only with hub_register, still under the thread’s id', async () => {
    const c = await codex(ROOT_META, process_({ env: { AGENT_HUB_AUTO_REGISTER: '0' } }));
    expect((await c.call('hub_claim', claim)).text).toMatch(/^NOT_REGISTERED: Call hub_register first/);
    await c.call('hub_register', register);
    expect(rows(c.ctx)).toMatchObject([{ session_id: ROOT, name: 'api' }]);
  });
});

describe('a resumed thread', () => {
  it.each([
    ['a chosen name', true, { name: 'api', name_auto: 0, task: 'the api' }],
    ['a default name', false, { name: 'x-1', name_auto: 1 }],
  ])('keeps its row, with %s', async (_name, chosen, expected) => {
    const first = await codex(ROOT_META);
    await (chosen ? first.call('hub_register', register) : first.call('hub_inbox'));
    startSessionRuntime(first.ctx, 60_000).stop();
    expect(rows(first.ctx)).toMatchObject([{ live: 0 }]);
    dead.add(first.ctx.pid);
    hub.clock.advance(3_600_000);
    const again = await codex(ROOT_META);
    await again.call('hub_inbox');
    expect(rows(again.ctx)).toMatchObject([{ session_id: ROOT, kind: 'codex', pid: again.ctx.pid, live: 1, ...expected }]);
  });

  it('gets a default name when another agent took its own', async () => {
    const first = await codex(ROOT_META);
    await first.call('hub_register', register);
    startSessionRuntime(first.ctx, 60_000).stop();
    const other = newSessionId();
    await (await codex({ threadId: other, sessionId: other })).call('hub_register', register);
    const again = await codex(ROOT_META);
    await again.call('hub_inbox');
    expect(rows(again.ctx).find((r) => r.session_id === ROOT)).toMatchObject({ name: 'x-1', name_auto: 1, task: 'the api', live: 1 });
  });
});

describe('two live processes on one thread', () => {
  it('the last caller holds the row, claims included; the other leaves it alone, also when it exits', async () => {
    const old = await codex(ROOT_META);
    const oldRuntime = startSessionRuntime(old.ctx, 60_000);
    await old.call('hub_register', register);
    await old.call('hub_claim', claim);
    const fresh = await codex(ROOT_META);
    await fresh.call('hub_inbox');
    expect(rows(fresh.ctx)).toMatchObject([{ name: 'api', pid: fresh.ctx.pid }]);

    const beat = rows(fresh.ctx)[0]?.heartbeat_at;
    hub.clock.advance(1_000);
    expect(heartbeat(old.ctx)).toBe('not-ours');
    expect(rows(fresh.ctx)).toMatchObject([{ pid: fresh.ctx.pid, heartbeat_at: beat }]);
    oldRuntime.stop();
    expect(rows(fresh.ctx)).toMatchObject([{ live: 1 }]);
    expect((await fresh.call('hub_who_owns', { target: 'src/a.ts' })).data.owners).toMatchObject([{ agent: 'api' }]);
    expect(heartbeat(fresh.ctx)).toBe('beat');
  });

  it('a newer call from the older process takes it back', async () => {
    const a = await codex(ROOT_META);
    const b = await codex(ROOT_META);
    await a.call('hub_inbox');
    await b.call('hub_inbox');
    await a.call('hub_list_agents');
    expect(rows(a.ctx)).toMatchObject([{ pid: a.ctx.pid }]);
    expect(heartbeat(b.ctx)).toBe('not-ours');
  });

  it('a process that lost the row does not keep a dead one alive in its sweep', async () => {
    const a = await codex(ROOT_META);
    const b = await codex(ROOT_META);
    await a.call('hub_inbox');
    await b.call('hub_inbox');
    dead.add(b.ctx.pid);
    expect(sweepDeadSessions(a.ctx)).toEqual([ROOT]);
  });

  it('swept while its process slept, it comes back at the heartbeat', async () => {
    const a = await codex(ROOT_META);
    await a.call('hub_register', register);
    hub.clock.advance(STALE_AFTER_MS + 1);
    expect(sweepDeadSessions(process_())).toEqual([ROOT]);
    expect(heartbeat(a.ctx)).toBe('revived');
    expect(rows(a.ctx)).toMatchObject([{ name: 'api', name_auto: 0, live: 1 }]);
  });
});

describe('a subagent', () => {
  async function withRoot() {
    const root = await codex(ROOT_META);
    await root.call('hub_register', register);
    return { root, sub: await codex(SUB_META) };
  }

  it('is no agent of its own: its claim is the main agent’s', async () => {
    const { root, sub } = await withRoot();
    expect((await sub.call('hub_claim', claim)).isError).toBe(false);
    expect(rows(root.ctx)).toMatchObject([{ session_id: ROOT, name: 'api', pid: root.ctx.pid }]);
    expect((await root.call('hub_who_owns', { target: 'src/a.ts' })).data.owners).toMatchObject([{ agent: 'api' }]);
  });

  it('can’t register or rename', async () => {
    const { root, sub } = await withRoot();
    expect((await sub.call('hub_register', { name: 'sub', task: 't' })).text).toMatch(/^INVALID_INPUT: You are a subagent/);
    expect(rows(root.ctx)).toMatchObject([{ name: 'api', task: 'the api' }]);
  });

  it('looking at the inbox does not count as the main agent having seen it', async () => {
    const { root, sub } = await withRoot();
    const id = newSessionId();
    const peer = await codex({ threadId: id, sessionId: id });
    await peer.call('hub_send', { to: 'api', kind: 'question', body: 'yours?' });
    const shown = () => root.ctx.db().prepare('SELECT coalesce(nudged_upto, 0) AS n FROM agents WHERE session_id = ?').get(ROOT)?.n;
    expect((await sub.call('hub_inbox')).data.messages).toHaveLength(1);
    expect(shown()).toBe(0);
    await root.call('hub_inbox');
    expect(shown()).toBe(1);
  });

  it('its process neither beats, nor ends the session when it exits', async () => {
    const { root, sub } = await withRoot();
    const runtime = startSessionRuntime(sub.ctx, 60_000);
    await sub.call('hub_claim', claim);
    expect(heartbeat(sub.ctx)).toBe('not-ours');
    runtime.stop();
    expect(rows(root.ctx)).toMatchObject([{ live: 1, pid: root.ctx.pid }]);
    expect((await root.call('hub_who_owns', { target: 'src/a.ts' })).data.owners).toHaveLength(1);
  });

  it.each([
    ['its process is gone, though nobody has swept it yet', (root: HubContext) => void dead.add(root.pid)],
    ['its heartbeat is stale', () => hub.clock.advance(STALE_AFTER_MS + 1)],
  ])('can’t act for a main agent that is not there: %s', async (_name, lose) => {
    const { root, sub } = await withRoot();
    lose(root.ctx);
    expect(rows(root.ctx)).toMatchObject([{ live: 1 }]);
    expect((await sub.call('hub_claim', claim)).text).toMatch(/^NOT_REGISTERED: You are a subagent/);
    expect(rows(root.ctx)).toHaveLength(1);
    expect((await sub.call('hub_list_agents')).data.agents).toEqual([]); // its own sweep does not spare the row
  });

  it('before its main agent joined it creates nothing, and works once that has', async () => {
    const sub = await codex(SUB_META);
    expect((await sub.call('hub_claim', claim)).text).toMatch(/^NOT_REGISTERED: You are a subagent/);
    expect(rows(sub.ctx)).toEqual([]);
    expect(heartbeat(sub.ctx)).not.toBe('revived');
    await (await codex(ROOT_META)).call('hub_register', register);
    expect((await sub.call('hub_claim', claim)).isError).toBe(false);
  });
});
