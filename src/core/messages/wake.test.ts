import { afterEach, describe, expect, it } from 'vitest';

import { heartbeat } from '../agents/heartbeat';
import { STALE_AFTER_MS, sweepDeadSessions } from '../agents/liveness';
import { registerAgent } from '../agents/register';
import { AgentName, AskInput, RegisterInput, ReplyInput, SendMessageInput } from '../schemas';
import { sharedHub } from '../testContext';
import { askQuestion } from './ask';
import { replyToMessage, sendMessage, withdrawMessage } from './send';
import { WAKES_PER_SENDER_PER_HOUR, pendingWakes, waitForWake } from './wake';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string) {
  const ctx = hub.agent();
  registerAgent(ctx, RegisterInput.parse({ name, task: `${name} task` }));
  return ctx;
}
type Ctx = ReturnType<typeof agent>;
const send = (from: Ctx, msg: Record<string, unknown>) => sendMessage(from, SendMessageInput.parse(msg));
const wakesFor = (ctx: Ctx) => pendingWakes(ctx.db(), ctx.session.id!, ctx.now()).map((m) => m.body);

describe('pendingWakes — what may wake an idle agent', () => {
  it('open questions only: not notices, not withdrawn, not expired, not from the gone', () => {
    const a = agent('a');
    const b = agent('b');
    const gone = agent('gone');
    send(a, { to: 'b', kind: 'notice', body: 'fyi' });
    send(a, { to: 'b', kind: 'question', body: 'live question' });
    const w = send(a, { to: 'b', kind: 'question', body: 'withdrawn' });
    withdrawMessage(a, { messageId: w.messageId });
    send(a, { to: 'b', kind: 'question', body: 'short wait', wait: '30s' });
    send(gone, { to: 'b', kind: 'question', body: 'ghost' });

    hub.clock.advance(31_000);
    expect(wakesFor(b)).toEqual(['live question', 'ghost']); // "gone" is not known dead yet
    hub.clock.advance(STALE_AFTER_MS);
    heartbeat(a);
    heartbeat(b);
    sweepDeadSessions(b);
    expect(wakesFor(b)).toEqual(['live question']);
  });

  it('rate-limits wakes per sender per hour', () => {
    const a = agent('a');
    const b = agent('b');
    const mark = b.db().prepare('UPDATE messages SET notified_at = ? WHERE id = ?');
    for (let i = 0; i < WAKES_PER_SENDER_PER_HOUR; i++) {
      const q = send(a, { to: 'b', kind: 'question', body: `q${i}` });
      mark.run(b.now(), q.messageId);
    }
    send(a, { to: 'b', kind: 'question', body: 'one too many', wait: '2h' });
    expect(wakesFor(b)).toEqual([]);
    hub.clock.advance(3_600_001);
    heartbeat(a);
    heartbeat(b);
    expect(wakesFor(b)).toEqual(['one too many']);
  });
});

describe('waitForWake — the doorbell', () => {
  it('resolves when ANOTHER connection inserts a question, and wakes for it only once', async () => {
    const a = agent('a');
    const b = agent('b');
    const waiter = hub.agent(); // the `hub wait` subprocess: its own connection, not registered
    const pending = waitForWake(waiter, AgentName.parse('b'), { timeoutMs: 5_000, pollMs: 20 });
    setTimeout(() => send(a, { to: 'b', kind: 'question', body: 'Is the split_edges lock yours?' }), 50);
    const outcome = await pending;
    expect(outcome.status).toBe('woken');
    if (outcome.status === 'woken') expect(outcome.messages.map((m) => [m.from, m.subject])).toEqual([['a', 'Is the split_edges lock yours?']]);

    const again = await waitForWake(waiter, AgentName.parse('b'), { timeoutMs: 100, pollMs: 20 });
    expect(again.status).toBe('timeout');
    void b;
  });

  it('stops when the session it waits for ends', async () => {
    const b = agent('b');
    const waiter = hub.agent();
    const pending = waitForWake(waiter, AgentName.parse('b'), { timeoutMs: 5_000, pollMs: 20 });
    setTimeout(() => b.db().prepare('UPDATE agents SET ended_at = heartbeat_at WHERE session_id = ?').run(b.session.id), 50);
    expect((await pending).status).toBe('ended');
  });

  it('refuses to wait for a name nobody holds', async () => {
    await expect(waitForWake(hub.agent(), AgentName.parse('nobody'), { timeoutMs: 100 })).rejects.toThrow(/No live agent/);
  });
});

describe('ask', () => {
  it('returns the reply when it arrives within the block', async () => {
    const a = agent('a');
    const b = agent('b');
    const asking = askQuestion(a, AskInput.parse({ to: 'b', body: 'yours?', block: '5s' }), { pollMs: 20 });
    setTimeout(() => {
      const [q] = pendingWakes(b.db(), b.session.id!, b.now());
      if (q) replyToMessage(b, ReplyInput.parse({ to: q.id, body: 'yes — leave it' }));
    }, 50);
    const result = await asking;
    expect(result.status).toBe('answered');
    if (result.status === 'answered') expect(result.reply).toMatchObject({ from: 'b', body: 'yes — leave it', unread: true });
  });

  it('hands back a pending result when nobody answers in time', async () => {
    const a = agent('a');
    agent('b');
    const result = await askQuestion(a, AskInput.parse({ to: 'b', body: 'yours?', block: '1s' }), { pollMs: 50 });
    expect(result).toMatchObject({ status: 'pending' });
    if (result.status === 'pending') expect(result.note).toContain('will show up in your inbox');
  });
});
