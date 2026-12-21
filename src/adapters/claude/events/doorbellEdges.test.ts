/**
 * The doorbell's gates and edges: when it doesn't start, when it leaves,
 * the claim's re-validation, and the hooks it shares state with (H2's turn
 * stamp, H3's held turn, dispatch keeping it away from `stop`).
 */
import { afterEach, describe, expect, it } from 'vitest';

import { endSession } from '../../../core/agents/liveness';
import { registerAgent } from '../../../core/agents/register';
import { readWaiterRow } from '../../../core/agents/waiter';
import { readCursor } from '../../../core/messages/cursors';
import { commitDoorbellWake, planDoorbellWake } from '../../../core/messages/doorbellWake';
import { readMessages } from '../../../core/messages/read';
import { pendingWakes } from '../../../core/messages/wake';
import { EpochMs, HarnessVersion, Pid, PromptId, ReadMessagesInput, RegisterInput } from '../../../core/schemas';
import { createLogger } from '../../../core/log';
import { sharedHub } from '../../../core/testContext';
import { claudeHook } from '../dispatch';
import { ClaudePayload } from '../payloads';
import { DOORBELL_DEFAULTS, doorbell } from './doorbell';
import { CLAUDE, LIFETIME_MS, doorbellKit } from './doorbellKit';
import { inTurn } from './inTurn';
import { stop } from './stop';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

describe('it never starts', () => {
  it.each([
    ['on a Claude Code verified below idle-wake', '2.1.352', {}],
    ['without a prompt_id', '2.1.353', { prompt_id: undefined }],
    ['for a subagent', '2.1.353', { agent_id: 'sub-1' }],
  ])('%s', async (_name, version, over) => {
    const k = doorbellKit(hub, version);
    const d = k.start({ payload: k.stopPayload(over) });
    await d.running;
    expect(d.sleeps).toBe(0);
    expect(d.result).toBeNull();
    expect(k.row()).toMatchObject({ waiter_pid: null });
  });

  it.each([
    ['for an unregistered Claude process', { session: null }],
    ['without a hub', { ctx: null, noHub: 'missing' as const }],
    ['without a Claude pid', { harnessPid: null }],
  ])('%s', async (_name, over) => {
    const k = doorbellKit(hub);
    let slept = false;
    const clock = { now: () => hub.clock.t, sleep: async () => void (slept = true) };
    const call = { ...k.call(k.stopPayload(), k.agent()), ...over };
    await expect(doorbell(call, { ...DOORBELL_DEFAULTS, clock })).resolves.toBeNull();
    expect(slept).toBe(false);
  });
});

describe('it leaves', () => {
  it('when Claude Code is gone', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    k.dead.add(CLAUDE);
    await d.step(6);
    expect(d.done).toBe(true);
    expect(k.row()).toMatchObject({ waiter_pid: null, delivery: 'turn-end' });
  });

  it('at its lifetime, a minute inside the hook timeout', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step(LIFETIME_MS / 1000 - 1);
    expect(d.done).toBe(false);
    await d.step(2);
    expect(d.done).toBe(true);
    expect(d.result).toBeNull();
    expect(k.row()).toMatchObject({ waiter_pid: null });
  });

  it('but moves to the new row when the MCP server restarted in the same Claude process', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    k.dead.add(k.mcp.pid);
    const fresh = k.agent();
    fresh.session.clientKind = 'claude-code';
    fresh.session.harness = { kind: 'claude-code', pid: CLAUDE, version: HarnessVersion.parse('2.1.353') };
    const next = registerAgent(fresh, RegisterInput.parse({ name: 'worker2', task: 't' })).agent.session_id;
    await d.step(6);
    expect(d.done).toBe(false);
    expect(readWaiterRow(fresh.db(), next)?.waiter_pid).toBe(d.ctx.pid);
  });
});

describe('the claim re-validates in its transaction', () => {
  function planned() {
    const k = doorbellKit(hub);
    const ctx = k.agent();
    const turn = { promptId: PromptId.parse('p1'), stopHookActive: false };
    ctx.db().prepare('UPDATE agents SET waiter_pid = ? WHERE session_id = ?').run(ctx.pid, k.me);
    const id = k.ask('q?');
    const row = readWaiterRow(ctx.db(), k.me);
    const plan = row && planDoorbellWake(ctx, row);
    if (!plan) throw new Error('expected a plan');
    return { k, ctx, turn, id, plan };
  }

  it('a cursor that moved since the plan → retry, nothing marked', () => {
    const { k, ctx, turn, id, plan } = planned();
    inTurn(k.call(k.prompt('p1'), k.agent())); // H2 digests it in-turn
    expect(commitDoorbellWake(ctx, k.me, ctx.pid, turn, plan)).toEqual({ status: 'retry' });
    expect(k.notified(id)).toEqual({ notified_at: null });
  });

  it('a question read since the plan → retry, nothing marked', () => {
    const { k, ctx, turn, id, plan } = planned();
    readMessages(k.mcp, ReadMessagesInput.parse({ messageIds: [id] }));
    expect(commitDoorbellWake(ctx, k.me, ctx.pid, turn, plan)).toEqual({ status: 'retry' });
    expect(k.notified(id)).toEqual({ notified_at: null });
  });

  it('a row swept since the plan → retry, nothing marked (claims resume after the revive)', () => {
    const { k, ctx, turn, id, plan } = planned();
    endSession(k.mcp.db(), k.me, EpochMs.parse(hub.clock.t));
    expect(commitDoorbellWake(ctx, k.me, ctx.pid, turn, plan)).toEqual({ status: 'retry' });
    expect(k.notified(id)).toEqual({ notified_at: null });
  });

  it('a slot taken by another doorbell → leave', () => {
    const { k, ctx, turn, plan } = planned();
    k.mcp.db().prepare('UPDATE agents SET waiter_pid = 4 WHERE session_id = ?').run(k.me);
    expect(commitDoorbellWake(ctx, k.me, ctx.pid, turn, plan)).toEqual({ status: 'leave' });
  });

  it('exactly one of two claims wins (a doorbell and hub wait share notified_at)', () => {
    const { k, ctx, turn, plan } = planned();
    k.mcp.db().prepare('UPDATE messages SET notified_at = 1').run(); // hub wait claimed it first
    expect(commitDoorbellWake(ctx, k.me, ctx.pid, turn, plan)).toEqual({ status: 'retry' });
  });

  it('6: hub wait still sees questions past the cursors (after defaults to 0)', () => {
    const { k, ctx, id } = planned();
    inTurn(k.call(k.prompt('p1'), k.agent()));
    expect(pendingWakes(ctx.db(), k.me, ctx.now()).map((m) => m.id)).toEqual([id]);
  });
});

describe('shared state with H2 and H3', () => {
  const tool = (tool_name: string, over: Record<string, unknown> = {}) =>
    ClaudePayload.parse({ hook_event_name: 'PostToolUse', cwd: 'C:\\work\\repo', tool_name, prompt_id: 'p9', ...over });
  const turnId = (k: ReturnType<typeof doorbellKit>) => readWaiterRow(k.mcp.db(), k.me)?.turn_id ?? null;

  it.each([
    ['a user prompt', (k: ReturnType<typeof doorbellKit>) => k.prompt('p9'), 'p9'],
    ['a main-thread tool call', () => tool('Bash'), 'p9'],
    ['a hub tool call (the first turn registers through one)', () => tool('mcp__agent-hub__hub_register'), 'p9'],
    ['a subagent tool call', () => tool('Bash', { agent_id: 'sub' }), null],
    ['a payload without prompt_id', () => tool('Bash', { prompt_id: undefined }), null],
  ] as const)('%s → turn_id %j', (_name, payload, expected) => {
    const k = doorbellKit(hub);
    const p = payload(k);
    if (p.hook_event_name !== 'PostToolUse' && p.hook_event_name !== 'UserPromptSubmit') throw new Error('in-turn payload expected');
    inTurn(k.call(p, k.agent()));
    expect(turnId(k)).toBe(expected);
  });

  it('H3 records the turn it held', () => {
    const k = doorbellKit(hub);
    k.ask('held?');
    expect(stop(k.call(k.stopPayload({ prompt_id: 'p4' }), k.agent()))).not.toBeNull();
    expect(readWaiterRow(k.mcp.db(), k.me)?.stop_held_turn).toBe('p4');
  });

  it('dispatch sends `doorbell` to the doorbell, never to H3 (its hold would be spent unseen)', async () => {
    const k = doorbellKit(hub, '2.1.352'); // the doorbell's capability gate returns at once
    k.ask('holdable?');
    const input = { ...JSON.parse(JSON.stringify(k.stopPayload())), session_id: 's' };
    const out = claudeHook('doorbell', input, {
      env: { CLAUDE_PID: String(CLAUDE) },
      ppid: Pid.parse(1),
      log: createLogger('t', { level: 'silent' }),
      openContext: () => k.agent(),
    });
    expect(out).toBeInstanceOf(Promise);
    await expect(out).resolves.toBeNull();
    expect(readCursor(k.mcp.db(), k.me, 'stop_held_upto')).toBe(0);
    expect(stop(k.call(k.stopPayload(), k.agent()))).not.toBeNull(); // H3 still holds it
  });
});
