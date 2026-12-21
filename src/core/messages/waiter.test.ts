/**
 * H4a: the waiter loop by session id, and the double wake fixed. Every waiter
 * here is its own context (connection) on one hub file, as separate `hub
 * wait` processes are. wake.test.ts keeps the pre-split cases unchanged.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { STALE_AFTER_MS } from '../agents/liveness';
import { registerAgent } from '../agents/register';
import { RegisterInput, SendMessageInput, type SessionId } from '../schemas';
import { sharedHub } from '../testContext';
import { sendMessage } from './send';
import { claimWakes, pendingWakes, waitForSessionWake } from './wake';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function pair() {
  const a = hub.agent();
  const b = hub.agent();
  registerAgent(a, RegisterInput.parse({ name: 'a', task: 't' }));
  const id = registerAgent(b, RegisterInput.parse({ name: 'b', task: 't' })).agent.session_id;
  const ask = (body: string) => sendMessage(a, SendMessageInput.parse({ to: 'b', kind: 'question', body }));
  return { a, b, id, ask };
}
const subjects = (rows: { body: string }[]) => rows.map((r) => r.body);
const wait = (id: SessionId, timeoutMs: number, sweep = false) =>
  waitForSessionWake(hub.agent(), id, { timeoutMs, pollMs: 20, sweep, view: (rows) => subjects(rows) });

describe('claimWakes — the double wake', () => {
  it('two waiters that both read the pending question: exactly one claims it', () => {
    const { id, ask } = pair();
    ask('yours?');
    const w1 = hub.agent();
    const w2 = hub.agent();
    const seen1 = pendingWakes(w1.db(), id, w1.now());
    const seen2 = pendingWakes(w2.db(), id, w2.now());
    expect([subjects(seen1), subjects(seen2)]).toEqual([['yours?'], ['yours?']]);
    expect(subjects(claimWakes(w1.db(), seen1, w1.now()))).toEqual(['yours?']);
    expect(claimWakes(w2.db(), seen2, w2.now())).toEqual([]);
  });

  it('two waiters running at once: one reports the question, the other keeps waiting', async () => {
    const { id, ask } = pair();
    const both = Promise.all([wait(id, 600), wait(id, 600)]);
    setTimeout(() => ask('yours?'), 50);
    const outcomes = await both;
    expect(outcomes.map((o) => o.status).sort()).toEqual(['timeout', 'woken']);
    const woken = outcomes.find((o) => o.status === 'woken');
    expect(woken?.status === 'woken' && woken.messages).toEqual(['yours?']);
  });
});

describe('waitForSessionWake', () => {
  it('waits by session id and renders with the given view', async () => {
    const { id, ask } = pair();
    const pending = wait(id, 5_000);
    setTimeout(() => ask('first line\nmore'), 50);
    const outcome = await pending;
    expect(outcome).toMatchObject({ status: 'woken', agent: { name: 'b' }, messages: ['first line\nmore'] });
  });

  it('sweep: false leaves a stale session alone; sweep: true ends it and refuses to wait', async () => {
    const { id } = pair();
    hub.clock.advance(STALE_AFTER_MS + 1);
    expect((await wait(id, 50, false)).status).toBe('timeout');
    await expect(wait(id, 50, true)).rejects.toThrow(/has ended/);
  });

  it('an ended session is refused up front', async () => {
    const { b, id } = pair();
    b.db().prepare('UPDATE agents SET ended_at = heartbeat_at WHERE session_id = ?').run(id);
    await expect(wait(id, 50)).rejects.toThrow(/register again/);
  });
});
