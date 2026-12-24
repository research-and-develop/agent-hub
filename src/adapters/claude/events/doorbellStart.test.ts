/**
 * The doorbell a session starts with (SessionStart): it covers the time
 * before the first turn, when no Stop has started one yet. Each part runs on
 * its own connection, as separate processes do.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../../core/agents/harness';
import { endSession } from '../../../core/agents/liveness';
import { getAgent } from '../../../core/agents/queries';
import { registerAgent } from '../../../core/agents/register';
import { readWaiterRow } from '../../../core/agents/waiter';
import { createLogger } from '../../../core/log';
import { sendMessage } from '../../../core/messages/send';
import { HarnessVersion, Pid, RegisterInput, SendMessageInput } from '../../../core/schemas';
import { sharedHub } from '../../../core/testContext';
import { claudeHook } from '../dispatch';
import { doorbell } from './doorbell';
import { CLAUDE, JOIN_MS, doorbellKit } from './doorbellKit';
import { inTurn } from './inTurn';
import { stop } from './stop';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

describe('a session with no turn yet', () => {
  it.each(['startup', 'resume', 'clear'])('is woken for a question (%s)', async (source) => {
    const k = doorbellKit(hub);
    const d = k.start({ payload: k.startPayload(source) });
    await d.step();
    expect(k.row()).toMatchObject({ waiter_pid: d.ctx.pid, delivery: 'idle-wake' });
    k.ask('Can you take the frontend part?');
    await d.step();
    expect(d.result?.wake).toMatch(/^agent-hub: you were woken because 1 question .*from `asker`/);
    expect(k.row()).toMatchObject({ waiter_pid: null });
  });

  it('a question that arrived before the doorbell started still wakes it', async () => {
    const k = doorbellKit(hub);
    k.ask('early?');
    const d = k.start({ payload: k.startPayload() });
    await d.step();
    expect(d.result).not.toBeNull();
  });

  it('its first turn retires the doorbell; that turn’s Stop starts the next', async () => {
    const k = doorbellKit(hub);
    const first = k.start({ payload: k.startPayload() });
    await first.step();
    inTurn(k.call(k.prompt('p1'), k.agent()));
    await first.step();
    expect([first.done, first.result]).toEqual([true, null]);
    const next = k.start();
    await next.step();
    expect(k.row()).toMatchObject({ waiter_pid: next.ctx.pid });
  });

  it('a held turn end counts as a turn, even one no hook recorded', async () => {
    const k = doorbellKit(hub);
    const d = k.start({ payload: k.startPayload() });
    await d.step();
    k.ask('held?');
    expect(stop(k.call(k.stopPayload(), k.agent()))).not.toBeNull();
    await d.step();
    expect([d.done, d.result]).toEqual([true, null]);
  });
});

describe('a session that has had a turn', () => {
  it.each(['startup', 'clear'])('%s: it leaves, and never takes the slot from the Stop doorbell', async (source) => {
    const k = doorbellKit(hub);
    inTurn(k.call(k.prompt('p1'), k.agent()));
    const waiting = k.start();
    await waiting.step();
    const late = k.start({ payload: k.startPayload(source) });
    await late.step();
    expect([late.done, late.result]).toEqual([true, null]);
    expect(k.row()).toMatchObject({ waiter_pid: waiting.ctx.pid });
  });

  it('compact: it never starts', async () => {
    const k = doorbellKit(hub);
    const d = k.start({ payload: k.startPayload('compact') });
    await d.running;
    expect(d.sleeps).toBe(0);
  });
});

describe('a session that has not joined yet (its MCP server is still starting)', () => {
  const OTHER = Pid.parse(888);

  function opening(title?: string) {
    const k = doorbellKit(hub);
    const ctx = k.agent();
    let pending: { ms: number; resolve: () => void } | null = null;
    const clock = { now: () => hub.clock.t, sleep: (ms: number) => new Promise<void>((resolve) => void (pending = { ms, resolve })) };
    let done = false;
    const call = { ...k.call(k.startPayload('startup', title), ctx), session: null, harnessPid: OTHER };
    const running = doorbell(call, { clock, settleMs: 100, refreshMs: 30_000, lifetimeMs: 60_000, joinMs: JOIN_MS, pollMs: 1_000 }).finally(() => (done = true));
    const settle = async () => {
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    };
    const step = async (n: number) => {
      for (let i = 0; i < n && !done; i++) {
        await settle();
        const p = pending as { ms: number; resolve: () => void } | null;
        if (!p) break;
        pending = null;
        hub.clock.advance(p.ms);
        p.resolve();
      }
      await settle();
    };
    const join = (version = '2.1.353') => {
      const mcp = k.agent();
      mcp.session.clientKind = 'claude-code';
      mcp.session.harness = { kind: 'claude-code', pid: OTHER, version: HarnessVersion.parse(version) };
      return registerAgent(mcp, RegisterInput.parse({ name: 'late', task: 't' })).agent.session_id;
    };
    return { k, ctx, running, step, join, isDone: () => done };
  }

  it('it waits for the session, raises its level to idle-wake, and wakes it', async () => {
    const o = opening();
    await o.step(3);
    expect(o.isDone()).toBe(false);
    const id = o.join();
    await o.step(3);
    expect(readWaiterRow(o.ctx.db(), id)?.waiter_pid).toBe(o.ctx.pid);
    expect(findSessionByHarness(o.ctx, 'claude-code', OTHER)?.agent.delivery).toBe('idle-wake');
    sendMessage(o.k.asker, SendMessageInput.parse({ to: 'late', kind: 'question', body: 'there?' }));
    await o.step(2);
    await expect(o.running).resolves.toMatchObject({ wake: expect.stringContaining('registered as `late`') });
  });

  it('it gives the session its name in Claude Code as soon as it has joined', async () => {
    const o = opening('My Window');
    await o.step(3);
    const id = o.join();
    await o.step(1);
    expect(getAgent(o.ctx.db(), id)).toMatchObject({ name: 'my-window', name_from: 'harness' });
    await o.step(2);
    sendMessage(o.k.asker, SendMessageInput.parse({ to: 'late', kind: 'question', body: 'there?' })); // its name until a moment ago
    await o.step(2);
    await expect(o.running).resolves.toMatchObject({ wake: expect.stringContaining('registered as `my-window`') });
  });

  it('…also when Claude Code can’t be woken', async () => {
    const o = opening('My Window');
    const id = o.join('2.1.352');
    await o.step(6);
    await expect(o.running).resolves.toBeNull();
    expect(getAgent(o.ctx.db(), id)?.name).toBe('my-window');
  });

  it('…and a question that waited for that name wakes it', async () => {
    const o = opening('My Window');
    const closed = o.k.agent();
    const { session_id } = registerAgent(closed, RegisterInput.parse({ name: 'my-window', task: 't' })).agent;
    sendMessage(o.k.asker, SendMessageInput.parse({ to: 'my-window', kind: 'question', body: 'still there?' }));
    endSession(closed.db(), session_id, closed.now()); // the window is closed, then its conversation resumed:
    o.join();
    await o.step(4);
    await expect(o.running).resolves.toMatchObject({ wake: expect.stringMatching(/1 question .*registered as `my-window`/s) });
  });

  it('it gives up when nobody joins', async () => {
    const o = opening();
    await o.step(JOIN_MS / 1000 + 1);
    await expect(o.running).resolves.toBeNull();
  });

  it('it leaves when Claude Code is gone', async () => {
    const o = opening();
    await o.step(1);
    o.k.dead.add(OTHER);
    await o.step(6);
    await expect(o.running).resolves.toBeNull();
  });

  it('it leaves a session whose Claude Code can’t be woken', async () => {
    const o = opening();
    const id = o.join('2.1.352');
    await o.step(6);
    await expect(o.running).resolves.toBeNull();
    expect(readWaiterRow(o.ctx.db(), id)?.waiter_pid).toBeNull();
  });
});

it('dispatch sends `start-doorbell` to the doorbell, not to H1', async () => {
  const k = doorbellKit(hub, '2.1.352'); // the capability gate returns at once
  const input = { ...JSON.parse(JSON.stringify(k.startPayload())), session_id: 's' };
  const out = claudeHook('start-doorbell', input, {
    env: { CLAUDE_PID: String(CLAUDE) },
    ppid: Pid.parse(1),
    log: createLogger('t', { level: 'silent' }),
    openContext: () => k.agent(),
  });
  expect(out).toBeInstanceOf(Promise);
  await expect(out).resolves.toBeNull();
});
