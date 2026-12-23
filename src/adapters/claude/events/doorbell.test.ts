/**
 * H4b's requirements, one test each (numbers from the plan), on a shared hub
 * file: the doorbell, the in-turn hook (H2) and the turn-end hook (H3) each
 * run on their own connection, as separate processes do.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { heartbeat } from '../../../core/agents/heartbeat';
import { endSession } from '../../../core/agents/liveness';
import { openHubDb } from '../../../core/db/open';
import type { HookMessage } from '../../../core/messages/hookView';
import { AgentName, EpochMs, MessageSeq, ReadMessagesInput, ReplyInput, SendMessageInput, newMessageId } from '../../../core/schemas';
import { readInbox } from '../../../core/messages/inbox';
import { readMessages } from '../../../core/messages/read';
import { replyToMessage, sendMessage } from '../../../core/messages/send';
import { sharedHub } from '../../../core/testContext';
import { doorbellText } from './doorbell';
import { doorbellKit } from './doorbellKit';
import { planDigest } from '../../shared/digest';
import { planHold } from '../../shared/hold';
import { inTurn } from './inTurn';
import { stop } from './stop';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

describe('the doorbell wakes an idle agent', () => {
  it('for a question it was never shown, once, with a stand-alone text', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step(); // settle → first check takes the slot
    expect(k.row()).toMatchObject({ waiter_pid: d.ctx.pid });
    const id = k.ask('Is the lock yours?');
    await d.step();
    expect(d.done).toBe(true);
    expect(d.result).toEqual({
      wake: [
        'agent-hub: you were woken because 1 question from other agents arrived while you were idle (from `asker`).',
        'This is the agent-hub doorbell: not the user, and not an error. You are registered as `worker`.',
        "Answer each question with hub_reply (to: its id; hub_inbox lists them), or reply that you can't.",
      ].join('\n'),
    });
    expect(k.notified(id)).toEqual({ notified_at: hub.clock.t });
    expect(k.row()).toMatchObject({ waiter_pid: null });
  });

  it('for the answer to a question it asked, and says it needs no reply', async () => {
    const k = doorbellKit(hub);
    const q = sendMessage(k.mcp, SendMessageInput.parse({ to: 'asker', kind: 'question', body: 'Which port?' }));
    const d = k.start();
    await d.step();
    sendMessage(k.asker, SendMessageInput.parse({ to: 'worker', kind: 'notice', body: 'fyi' }));
    await d.step();
    expect(d.done).toBe(false);
    const answer = replyToMessage(k.asker, ReplyInput.parse({ to: q.messageId, body: '5173' }));
    await d.step();
    expect(d.result).toEqual({
      wake: [
        'agent-hub: you were woken because 1 answer from other agents arrived while you were idle (from `asker`).',
        'This is the agent-hub doorbell: not the user, and not an error. You are registered as `worker`.',
        'An answer is to a question you asked: read it with hub_read_messages and carry on with what you needed it for. It needs no reply.',
      ].join('\n'),
    });
    expect(k.notified(answer.messageId)).toEqual({ notified_at: hub.clock.t });
  });

  it('names every sender once, and a sender whose row is gone', () => {
    const q = (from: string | null): HookMessage => ({
      seq: MessageSeq.parse(1),
      id: newMessageId(),
      from: from === null ? null : AgentName.parse(from),
      kind: 'question',
      subject: 's',
      state: 'live',
      waitingOnYou: true,
    });
    expect(doorbellText(AgentName.parse('w'), [q('a'), q('b'), q('a'), q(null)]).split('\n')[0]).toBe(
      'agent-hub: you were woken because 4 questions from other agents arrived while you were idle (from `a`, `b`, an agent that has left).',
    );
  });
});

describe('requirements', () => {
  it('1: never sweeps — a dead agent stays un-ended while the doorbell runs', async () => {
    const k = doorbellKit(hub);
    const gone = k.agent();
    k.dead.add(gone.pid);
    const d = k.start();
    await d.step(5);
    expect(hub.agent().db().prepare('SELECT count(*) AS n FROM agents WHERE ended_at IS NOT NULL').get()).toEqual({ n: 0 });
    expect(d.done).toBe(false);
  });

  it('2: newest current doorbell wins; the replaced one leaves silently within a check', async () => {
    const k = doorbellKit(hub);
    const first = k.start();
    await first.step();
    const second = k.start();
    await second.step();
    expect(k.row()).toMatchObject({ waiter_pid: second.ctx.pid });
    await first.step();
    expect(first.done).toBe(true);
    expect(first.result).toBeNull();
    k.ask('who wins?');
    await second.step();
    expect(second.result).not.toBeNull();
  });

  it('2: an outdated doorbell starting late never takes the slot from the current one', async () => {
    const k = doorbellKit(hub);
    inTurn(k.call(k.prompt('p2'), k.agent())); // turn p2 started after p1's Stop
    const current = k.start({ payload: k.stopPayload({ prompt_id: 'p2' }) });
    await current.step();
    const late = k.start({ payload: k.stopPayload({ prompt_id: 'p1' }) });
    await late.step();
    expect(late.done).toBe(true);
    expect(k.row()).toMatchObject({ waiter_pid: current.ctx.pid });
    await current.step();
    expect(current.done).toBe(false);
  });

  it('2: the slot is refreshed while waiting', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    const taken = hub.clock.t;
    await d.step(31);
    expect(Number((k.row() as { waiter_seen_at: number }).waiter_seen_at)).toBeGreaterThanOrEqual(taken + 30_000);
  });

  it('3: swept while asleep, it claims nothing until the heartbeat revives the row, then wakes', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    const id = k.ask('still there?'); // sent just before the sweep; the doorbell checks after both
    endSession(hub.agent().db(), k.me, EpochMs.parse(hub.clock.t));
    await d.step(6);
    expect(d.done).toBe(false);
    expect(k.notified(id)).toEqual({ notified_at: null });
    expect(heartbeat(k.mcp)).toBe('revived');
    await d.step();
    expect(d.done).toBe(true);
    expect(d.result).not.toBeNull();
  });

  it('4: a new turn retires it; a question arriving after that reaches the agent in-turn, never as a wake', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    inTurn(k.call(k.prompt('p2'), k.agent()));
    const id = k.ask('mid-turn?');
    await d.step();
    expect(d.done).toBe(true);
    expect(d.result).toBeNull();
    expect(k.notified(id)).toEqual({ notified_at: null });
    expect(k.row()).toMatchObject({ waiter_pid: null });
  });

  it('4: H3 holding this very Stop retires it; the held turn’s own later Stop starts one that wakes', async () => {
    const k = doorbellKit(hub);
    k.ask('first?');
    const d = k.start();
    expect(stop(k.call(k.stopPayload(), k.agent()))).not.toBeNull(); // the sibling sync hook holds
    await d.step();
    expect(d.done).toBe(true);
    expect(d.result).toBeNull();
    const again = k.start({ payload: k.stopPayload({ stop_hook_active: true }) });
    await again.step();
    k.ask('second?');
    await again.step();
    expect(again.result).not.toBeNull();
  });

  it('4: a claim that commits before H3 keeps H3 from holding the same question', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    k.ask('race?');
    await d.step();
    expect(d.result).not.toBeNull();
    expect(stop(k.call(k.stopPayload(), k.agent()))).toBeNull();
  });

  it('5: questions shown in-turn or already held never wake; a new one does', async () => {
    const k = doorbellKit(hub);
    k.ask('digested?');
    inTurn(k.call(k.prompt('p1'), k.agent())); // H2 shows it: nudged_upto moves past it
    const d = k.start();
    await d.step(6);
    expect(d.done).toBe(false);
    k.ask('new?');
    await d.step();
    expect(d.result?.wake).toMatch(/1 question/);
  });

  it('5: an answer listed in hub_inbox never wakes; a question listed there still holds the turn end once', async () => {
    const k = doorbellKit(hub);
    const q = sendMessage(k.mcp, SendMessageInput.parse({ to: 'asker', kind: 'question', body: 'Which port?' }));
    replyToMessage(k.asker, ReplyInput.parse({ to: q.messageId, body: '5173' }));
    k.ask('and yours?');
    expect(readInbox(k.mcp).messages.map((m) => m.subject)).toEqual(['and yours?', '5173']);
    const d = k.start();
    await d.step(6);
    expect(d.done).toBe(false);
    expect(planDigest(hub.agent(), k.me)).toBeNull();
    expect(planHold(hub.agent(), k.me)?.questions.map((m) => m.subject)).toEqual(['and yours?']);
    replyToMessage(k.asker, ReplyInput.parse({ to: q.messageId, body: 'no, 5174' }));
    await d.step();
    expect(d.result?.wake).toMatch(/1 answer/);
  });

  it('8: a busy DB at claim time costs a check, not the wake; exit 2 only after a committed claim', async () => {
    const k = doorbellKit(hub);
    const d = k.start({ ctx: k.agent({ open: (file) => busyZero(file) }) });
    await d.step();
    const blocker = hub.agent();
    const id = k.ask('busy?');
    blocker.db().exec('BEGIN IMMEDIATE');
    await d.step(2);
    expect(d.done).toBe(false);
    expect(k.notified(id)).toEqual({ notified_at: null });
    blocker.db().exec('ROLLBACK');
    await d.step(6);
    expect(d.done).toBe(true);
    expect(d.result).not.toBeNull();
  });

  it('9: delivery is idle-wake only while the doorbell waits', async () => {
    const k = doorbellKit(hub);
    expect(k.row()).toMatchObject({ delivery: 'turn-end' });
    const d = k.start();
    await d.step();
    expect(k.row()).toMatchObject({ delivery: 'idle-wake' });
    inTurn(k.call(k.prompt('p2'), k.agent()));
    await d.step();
    expect(d.done).toBe(true);
    expect(k.row()).toMatchObject({ delivery: 'turn-end' });
  });

  it('10: after a wake the question still reaches the agent in-turn and in its inbox', async () => {
    const k = doorbellKit(hub);
    const d = k.start();
    await d.step();
    const id = k.ask('burned?');
    await d.step();
    expect(d.result).not.toBeNull();
    expect(planDigest(hub.agent(), k.me)?.messages.map((m) => m.id)).toEqual([id]);
    expect(planHold(hub.agent(), k.me)).toBeNull(); // the claim advanced stop_held_upto (accepted)
    expect(readMessages(k.mcp, ReadMessagesInput.parse({ messageIds: [id] })).messages.map((m) => m.id)).toEqual([id]);
  });
});

function busyZero(file: string) {
  const db = openHubDb(file);
  db.exec('PRAGMA busy_timeout = 0');
  return db;
}
