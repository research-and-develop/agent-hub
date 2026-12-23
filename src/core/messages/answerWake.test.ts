/** An answer wakes the agent that asked; what doesn't, and what the sender is told about delivery. */
import { afterEach, describe, expect, it } from 'vitest';

import { heartbeat } from '../agents/heartbeat';
import { STALE_AFTER_MS, sweepDeadSessions } from '../agents/liveness';
import { registerAgent } from '../agents/register';
import { RegisterInput, ReplyInput, SendMessageInput, type DeliveryLevel, type MessageKind } from '../schemas';
import { sharedHub } from '../testContext';
import { replyToMessage, sendMessage, withdrawMessage } from './send';
import { WAKES_PER_SENDER_PER_HOUR, claimWakes, pendingWakes, wakeCount } from './wake';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string) {
  const ctx = hub.agent();
  registerAgent(ctx, RegisterInput.parse({ name, task: 't' }));
  return ctx;
}
type Ctx = ReturnType<typeof agent>;
const send = (from: Ctx, to: string, kind: MessageKind, body: string, over: Record<string, unknown> = {}) =>
  sendMessage(from, SendMessageInput.parse({ to, kind, body, ...over }));
const reply = (from: Ctx, to: string, body: string, over: Record<string, unknown> = {}) => replyToMessage(from, ReplyInput.parse({ to, body, ...over }));
const pending = (ctx: Ctx) => pendingWakes(ctx.db(), ctx.session.id!, ctx.now());
const wakes = (ctx: Ctx) => pending(ctx).map((m) => m.body);

describe('an answer', () => {
  it('wakes the agent that asked, once; its thanks wakes nobody', () => {
    const a = agent('a');
    const b = agent('b');
    const q = send(a, 'b', 'question', 'yours?');
    const answer = reply(b, q.messageId, 'yes');
    expect(wakes(a)).toEqual(['yes']);
    expect(wakes(b)).toEqual([]);
    expect(claimWakes(a.db(), pending(a), a.now())).toHaveLength(1);
    expect(wakes(a)).toEqual([]);
    reply(a, answer.messageId, 'thanks');
    expect(wakes(b)).toEqual([]);
  });

  it('a late one, a second one, and one whose sender has left still wake', () => {
    const a = agent('a');
    const b = agent('b');
    const q = send(a, 'b', 'question', 'yours?', { wait: '30s' });
    hub.clock.advance(31_000);
    reply(b, q.messageId, 'late');
    reply(b, q.messageId, 'one more thing');
    hub.clock.advance(STALE_AFTER_MS);
    heartbeat(a);
    sweepDeadSessions(a);
    expect(b.db().prepare("SELECT ended_at IS NOT NULL AS ended FROM agents WHERE name = 'b'").get()).toEqual({ ended: 1 });
    expect(wakes(a)).toEqual(['late', 'one more thing']);
  });

  it.each([
    ['to a question taken back', (a: Ctx, b: Ctx) => {
      const q = send(a, 'b', 'question', 'never mind?');
      withdrawMessage(a, { messageId: q.messageId });
      reply(b, q.messageId, 'yes');
    }],
    ['to a question replaced by a newer one', (a: Ctx, b: Ctx) => {
      const q = send(a, 'b', 'question', 'old?', { about: 'src/a.ts' });
      send(a, 'b', 'question', 'new?', { about: 'src/a.ts' });
      reply(b, q.messageId, 'yes');
    }],
    ['to a notice', (a: Ctx, b: Ctx) => reply(b, send(a, 'b', 'notice', 'fyi').messageId, 'ok')],
    ['a plain notice', (_a: Ctx, b: Ctx) => send(b, 'a', 'notice', 'fyi')],
  ])('no wake: %s', (_name, act) => {
    const a = agent('a');
    const b = agent('b');
    act(a, b);
    expect(wakes(a)).toEqual([]);
  });

  it('counts against the sender’s hourly budget like a question', () => {
    const a = agent('a');
    const b = agent('b');
    for (let i = 0; i < WAKES_PER_SENDER_PER_HOUR; i++) {
      reply(b, send(a, 'b', 'question', `q${i}`).messageId, `r${i}`);
      claimWakes(a.db(), pending(a), a.now());
    }
    reply(b, send(a, 'b', 'question', 'one more').messageId, 'too many');
    expect(wakes(a)).toEqual([]);
  });
});

describe('what the sender is told', () => {
  const level = (ctx: Ctx, delivery: DeliveryLevel) => ctx.db().prepare('UPDATE agents SET delivery = ? WHERE session_id = ?').run(delivery, ctx.session.id);

  it.each([
    ['idle-wake', 'question', /b is woken for it if idle/],
    ['idle-wake', 'notice', /b sees it in its next turn: a notice doesn't wake/],
    ['turn-end', 'question', /during its current turn\. If it is idle it can't be woken now/],
    ['pull', 'question', /b can't be woken: it sees this the next time it checks its inbox/],
  ] as const)('%s, a %s', (delivery, kind, text) => {
    const a = agent('a');
    level(agent('b'), delivery);
    expect(send(a, 'b', kind, 'x').delivery).toMatch(text);
  });

  it('an answer is announced as a wake, a reply to a notice is not', () => {
    const a = agent('a');
    const b = agent('b');
    level(a, 'idle-wake');
    expect(reply(b, send(a, 'b', 'question', 'q?').messageId, 'yes').delivery).toMatch(/a is woken for it if idle/);
    expect(reply(b, send(a, 'b', 'notice', 'fyi').messageId, 'ok').delivery).toMatch(/doesn't wake/);
  });
});

it.each([
  [['question'], '1 question'],
  [['notice', 'notice'], '2 answers'],
  [['question', 'notice', 'notice'], '1 question and 2 answers'],
] as const)('wakeCount(%j)', (kinds, text) => expect(wakeCount(kinds)).toBe(text));
