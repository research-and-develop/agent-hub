/**
 * `opencode_hook` through the MCP server, minus the process: what the plugin inside
 * OpenCode sends, and who the session is then. The plugin itself is `src/plugin/`.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { LATE_MS } from '../adapters/opencode/dispatch';
import { OpenCodeSessionId, hubSessionId } from '../adapters/opencode/sessionId';
import { ANSWERS, OPENCODE_HOOK, PLUGIN_CLIENT } from '../adapters/opencode/wire';
import { heartbeat } from '../core/agents/heartbeat';
import { readWaiterRow, takeWaiterSlot } from '../core/agents/waiter';
import type { HubContext } from '../core/context';
import { commitDoorbellWake, planDoorbellWake } from '../core/messages/doorbellWake';
import { PromptId } from '../core/schemas';
import { sharedHub, type TestContextOptions } from '../core/testContext';
import { startSessionRuntime } from './runtime';
import { createHubServer } from './server';
import { connectTestClient } from './testClient';
import { TOOLS } from './tools';

const PLUGIN = { name: PLUGIN_CLIENT, version: '2.7.0' };
const SESSION = hubSessionId(OpenCodeSessionId.parse('ses_one'));
const OTHER = hubSessionId(OpenCodeSessionId.parse('ses_two'));
const as = (session: string) => ({ threadId: session, sessionId: session });
const register = { name: 'api', task: 'the api' };
const claim = { target: 'src/a.ts', reason: 'x' };

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

/** One hub process of the plugin, serving `session`. */
async function child(session: string = SESSION, over: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) {
  const ctx = hub.agent({ defaultNames: true, project: 'D:\\dev\\x', cwd: 'D:\\dev\\x', isPidAlive: (p) => !dead.has(p), ...over });
  const client = await connectTestClient(ctx, PLUGIN);
  /** The answer, or null for none. Never an error. */
  const hook = async (args: Record<string, unknown>, meta: Record<string, unknown> = as(session)) => {
    const { content, isError } = await client.callTool(OPENCODE_HOOK, args, meta);
    expect(isError).toBeUndefined();
    return content[0] ? (JSON.parse(content[0].text) as Record<string, unknown>) : null;
  };
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool(name, args, as(session));
    return { isError: r.isError === true, text: r.content[0]?.text ?? '' };
  };
  return { ctx, client, hook, tool };
}
async function asker() {
  const c = await child(OTHER);
  await c.tool('hub_register', { name: 'asker', task: 'asks' });
  return async (body = 'yours?') => expect((await c.tool('hub_send', { to: 'api', kind: 'question', body })).isError).toBe(false);
}
const rows = (ctx: HubContext) =>
  ctx.db().prepare('SELECT session_id, name, name_auto, task, kind, pid, turn_id, hook_seen_at, delivery, harness, harness_version, ended_at IS NULL AS live FROM agents ORDER BY started_at, rowid').all().map((r) => ({ ...r }) as Record<string, unknown>);
const mine = (ctx: HubContext) => rows(ctx).find((r) => r.session_id === SESSION);
const cursor = (ctx: HubContext) => readWaiterRow(ctx.db(), SESSION)?.nudged_upto;
const owners = async (c: Awaited<ReturnType<typeof child>>) => (JSON.parse((await c.tool('hub_who_owns', { target: 'src/a.ts' })).text) as { owners: unknown[] }).owners;
const turn = (n: number) => ({ event: 'step', turn: `t${n}` });

describe('which client this is for', () => {
  const plain = TOOLS.map((t) => t.name);
  it.each([
    ['the plugin', PLUGIN, [...plain, OPENCODE_HOOK], 0],
    ['an OpenCode that starts the hub from its own config', { name: 'opencode', version: '2.7.0' }, plain, 1],
  ])('%s: its tools, and whether it joins at the handshake', async (_name, info, tools, joined) => {
    const ctx = hub.agent({ defaultNames: true });
    const client = await connectTestClient(ctx, info);
    expect((await client.listTools()).map((t) => t.name)).toEqual(tools);
    expect(rows(ctx)).toHaveLength(joined);
    if (joined) expect(rows(ctx)).toMatchObject([{ kind: 'opencode', harness: 'opencode' }]);
  });
});

describe('joining', () => {
  it.each<[string, (c: Awaited<ReturnType<typeof child>>) => Promise<unknown>]>([
    ['open', (c) => c.hook({ event: 'open' })],
    ['a step', (c) => c.hook(turn(1))],
    ['an edit', (c) => c.hook({ event: 'edit', cwd: 'D:\\dev\\x', paths: ['a.ts'] })],
    ['a hub tool', (c) => c.tool('hub_inbox')],
  ])('the first call joins, under the id made from the session’s: %s', async (_name, first) => {
    const c = await child();
    await first(c);
    expect(rows(c.ctx)).toMatchObject([{ session_id: SESSION, name: 'x-1', kind: 'opencode', harness: 'opencode', harness_version: '2.7.0', pid: c.ctx.pid, live: 1 }]);
  });

  it('two sessions in one folder are two agents', async () => {
    const a = await child();
    await a.hook({ event: 'open' });
    await (await child(OTHER)).hook({ event: 'open' });
    expect(rows(a.ctx).map((r) => r.name)).toEqual(['x-1', 'x-2']);
  });

  it('`open` says whether the hub knows the session, and the last message position from before it joined', async () => {
    const first = await child();
    expect(ANSWERS.open.parse(await first.hook({ event: 'open' }))).toEqual({ start: 'new', floor: 0 });
    await first.tool('hub_register', register);
    await (await asker())();
    expect(await (await child()).hook({ event: 'open' })).toEqual({ start: 'resume', floor: 1 });
  });

  it('with AGENT_HUB_AUTO_REGISTER=0 it is answered, and joins only when the agent registers', async () => {
    const c = await child(SESSION, { env: { AGENT_HUB_AUTO_REGISTER: '0' } });
    expect(await c.hook({ event: 'open' })).toEqual({ start: 'new', floor: 0 });
    expect(await c.hook(turn(1))).toBeNull();
    expect(rows(c.ctx)).toEqual([]);
    await c.tool('hub_register', register);
    expect(rows(c.ctx)).toMatchObject([{ session_id: SESSION, name: 'api' }]);
  });

  it('errors name OpenCode: a call that says no session, and one from another session', async () => {
    const c = await child();
    const nobody = await c.client.callTool('hub_claim', claim);
    expect(nobody.content[0]?.text).toMatch(/^NOT_REGISTERED: OpenCode did not say which thread/);
    await c.hook({ event: 'open' });
    const stranger = await c.client.callTool('hub_claim', claim, as(OTHER));
    expect(stranger.content[0]?.text).toMatch(/already serves another thread\. Restart OpenCode,/);
  });
});

describe('two processes for one session', () => {
  async function replaced() {
    const old = await child();
    const runtime = startSessionRuntime(old.ctx, 60_000);
    await old.tool('hub_register', register);
    await old.tool('hub_claim', claim);
    return { old, runtime, fresh: await child() };
  }

  it('the new one takes the session over with name, task and claims; the old one’s end changes nothing', async () => {
    const { old, runtime, fresh } = await replaced();
    await fresh.hook({ event: 'open' });
    expect(rows(fresh.ctx)).toMatchObject([{ name: 'api', task: 'the api', pid: fresh.ctx.pid }]);
    expect(heartbeat(old.ctx)).toBe('not-ours');
    runtime.stop();
    expect(rows(fresh.ctx)).toMatchObject([{ live: 1, pid: fresh.ctx.pid }]);
    expect(await owners(fresh)).toMatchObject([{ agent: 'api' }]);
  });

  it('a wait leaves a session alone that another live process holds', async () => {
    const { old, fresh } = await replaced();
    expect(ANSWERS.wait.parse(await fresh.hook({ event: 'wait', held: false, turn: 't1' }))).toEqual({ kind: 'elsewhere' });
    expect(rows(fresh.ctx)).toMatchObject([{ pid: old.ctx.pid }]);
  });

  it('but takes one whose process is gone, and then waits until it is cancelled', async () => {
    const { old } = await replaced();
    dead.add(old.ctx.pid);
    const ctx = hub.agent({ defaultNames: true, project: 'D:\\dev\\x', isPidAlive: (p) => !dead.has(p) });
    const server = createHubServer(ctx);
    await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: PLUGIN } });
    await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    let answer: unknown = 'pending';
    const call = server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: OPENCODE_HOOK, arguments: { event: 'wait', held: false, turn: 't1' }, _meta: as(SESSION) } }).then((a) => (answer = a));
    await new Promise((r) => setTimeout(r, 30));
    expect(answer).toBe('pending');
    expect(mine(ctx)).toMatchObject({ name: 'api', pid: ctx.pid, live: 1 });
    await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
    await call;
    expect(answer).toBeNull();
  });
});

describe('a step', () => {
  async function named() {
    const c = await child();
    await c.tool('hub_register', register);
    return { ...c, ask: await asker() };
  }

  it('shows what arrived, once, and records the turn and that hooks run', async () => {
    const c = await named();
    expect(await c.hook(turn(1))).toBeNull();
    expect(mine(c.ctx)).toMatchObject({ turn_id: 't1', hook_seen_at: hub.clock.t, delivery: 'turn-end' });
    await c.ask('Is the lock yours?');
    await c.ask('And this one?');
    expect(ANSWERS.step.parse(await c.hook(turn(1)))).toEqual({
      notes: [{ description: 'agent-hub: 2 messages', text: expect.stringMatching(/^agent-hub: 2 new messages for you \(2 questions waiting on you\):\n- question "Is the lock yours\?" from agent `asker`, not from the user/) as string }],
    });
    expect(await c.hook(turn(2))).toBeNull();
    expect(mine(c.ctx)).toMatchObject({ turn_id: 't2' });
  });

  it('that took too long shows nothing and marks nothing: the next one shows it', async () => {
    const c = await named();
    await c.ask();
    const call = c.hook(turn(1));
    hub.clock.advance(LATE_MS);
    expect(await call).toBeNull();
    expect(cursor(c.ctx)).toBe(0);
    expect(await c.hook(turn(1))).toMatchObject({ notes: [{}] });
  });

  it('that was cancelled, even right behind it in the pipe, marks nothing', async () => {
    const c = await named();
    await c.ask();
    const server = createHubServer(c.ctx);
    await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: PLUGIN } });
    const call = server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: OPENCODE_HOOK, arguments: turn(1), _meta: as(SESSION) } });
    await server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } });
    expect(await call).toBeNull();
    expect(cursor(c.ctx)).toBe(0);
  });

  it('only steps and turn ends count as hooks that ran', async () => {
    const c = await named();
    await c.hook({ event: 'open' });
    await c.hook({ event: 'edit', cwd: 'D:\\dev\\x', paths: ['a.ts'] });
    expect(mine(c.ctx)).toMatchObject({ hook_seen_at: null, turn_id: null, delivery: 'pull' });
    expect(await c.hook({ event: 'idle', turn: 't1', held: false })).toBeNull();
    expect(mine(c.ctx)).toMatchObject({ hook_seen_at: hub.clock.t, turn_id: 't1', delivery: 'turn-end' });
  });
});

describe('`unwake`', () => {
  it('a wake that started no turn is given back, also by a newer process, without taking the session', async () => {
    const c = await child();
    await c.tool('hub_register', register);
    await (await asker())();
    const at = { promptId: PromptId.parse('t1'), stopHookActive: false };
    const claimed = () => {
      takeWaiterSlot(c.ctx.db(), SESSION, c.ctx.pid, at, c.ctx.now());
      const row = readWaiterRow(c.ctx.db(), SESSION);
      const plan = row && planDoorbellWake(c.ctx, row);
      return plan && commitDoorbellWake(c.ctx, SESSION, c.ctx.pid, at, plan);
    };
    const wake = claimed();
    if (wake?.status !== 'woken') throw new Error('expected a wake');
    expect(claimed()).toBeNull();
    expect(await (await child()).hook({ event: 'unwake', receipt: wake.receipt })).toBeNull();
    expect(mine(c.ctx)).toMatchObject({ pid: c.ctx.pid });
    expect(claimed()).toMatchObject({ status: 'woken' });
  });
});

describe('it fails open: no answer, never an error', () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown> | undefined]>([
    ['an event it does not know', { event: 'dream' }, as(SESSION)],
    ['nothing', {}, as(SESSION)],
    ['no session named', { event: 'open' }, {}],
    ['a session id that is not the hub’s form', { event: 'open' }, as('ses_one')],
  ])('%s', async (_name, args, meta) => {
    const c = await child();
    expect(await c.hook(args, meta)).toBeNull();
    expect(rows(c.ctx)).toEqual([]);
  });

  it('a hub that can’t be opened', async () => {
    const c = await child(SESSION, { open: () => null });
    for (const event of [{ event: 'open' }, turn(1), { event: 'wait', held: false }]) expect(await c.hook(event)).toBeNull();
  });

  it('a call for another session than the one this process serves', async () => {
    const c = await child();
    await c.hook({ event: 'open' });
    expect(await c.hook(turn(1), as(OTHER))).toBeNull();
    expect(rows(c.ctx)).toHaveLength(1);
  });
});
