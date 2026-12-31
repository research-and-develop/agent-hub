/** Giving a wake's claim back. Planning and claiming: the doorbell's tests (`adapters/claude/events`), and `mcp/codexWaker.test.ts`. */
import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../agents/register';
import { readWaiterRow, takeWaiterSlot } from '../agents/waiter';
import { PromptId, RegisterInput, SendMessageInput } from '../schemas';
import { sharedHub } from '../testContext';
import { commitDoorbellWake, planDoorbellWake, returnDoorbellWake } from './doorbellWake';
import { sendMessage } from './send';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function claimed() {
  const me = hub.agent();
  const session = registerAgent(me, RegisterInput.parse({ name: 'me', task: 't' })).agent.session_id;
  const asker = hub.agent();
  registerAgent(asker, RegisterInput.parse({ name: 'asker', task: 't' }));
  const ask = (body: string) => sendMessage(asker, SendMessageInput.parse({ to: 'me', kind: 'question', body }));
  const turn = { promptId: PromptId.parse('p1'), stopHookActive: false };
  const claim = () => {
    takeWaiterSlot(me.db(), session, me.pid, turn, me.now());
    const row = readWaiterRow(me.db(), session);
    const plan = row && planDoorbellWake(me, row);
    return plan && commitDoorbellWake(me, session, me.pid, turn, plan);
  };
  ask('one');
  ask('two');
  const first = claim();
  if (first?.status !== 'woken') throw new Error('expected a wake');
  const held = () => readWaiterRow(me.db(), session)?.stop_held_upto;
  return { me, session, ask, claim, first, held };
}
const subjects = (c: ReturnType<ReturnType<typeof claimed>['claim']>) => (c?.status === 'woken' ? c.messages.map((m) => m.subject) : c);

describe('returnDoorbellWake', () => {
  it('the same messages can wake again, and hold a turn end again', () => {
    const { me, session, claim, first, held } = claimed();
    expect(claim()).toBeNull(); // spent
    expect(held()).toBe(first.receipt.heldTo);
    returnDoorbellWake(me, session, first.receipt);
    expect(held()).toBe(first.receipt.heldFrom);
    expect(subjects(claim())).toEqual(['one', 'two']);
  });

  it('a turn end held since keeps its place', () => {
    const { me, session, first, held } = claimed();
    const later = first.receipt.heldTo + 5;
    me.db().prepare('UPDATE agents SET stop_held_upto = ? WHERE session_id = ?').run(later, session);
    returnDoorbellWake(me, session, first.receipt);
    expect(held()).toBe(later);
  });

  it('gives back only what it claimed', () => {
    const { me, session, ask, claim, first } = claimed();
    hub.clock.advance(1);
    ask('three');
    expect(subjects(claim())).toEqual(['three']);
    returnDoorbellWake(me, session, first.receipt);
    const marked = me.db().prepare('SELECT body FROM messages WHERE notified_at IS NOT NULL').all().map((m) => m.body);
    expect(marked).toEqual(['three']);
  });
});
