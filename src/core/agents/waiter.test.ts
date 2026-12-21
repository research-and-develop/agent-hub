import { describe, expect, it } from 'vitest';

import { openTestHubDb } from '../db/open';
import { seedAgent } from '../db/testSeed';
import { EpochMs, Pid, PromptId, SessionId } from '../schemas';
import { endSession } from './liveness';
import { markStopHeld, readTurnState, stampTurn } from './turn';
import { isCurrent, leaveWaiterSlot, readWaiterRow, refreshWaiterSlot, takeWaiterSlot } from './waiter';

const P1 = PromptId.parse('p1');
const P2 = PromptId.parse('p2');
const ME = Pid.parse(5001);
const OTHER = Pid.parse(5002);
const now = EpochMs.parse(50_000);

function session() {
  const db = openTestHubDb();
  const id = SessionId.parse(seedAgent(db, { name: 'worker' }));
  return { db, id };
}

describe('turn identity', () => {
  it('stamps a changed turn once and reads it back with the in-turn cursor', () => {
    const { db, id } = session();
    expect(readTurnState(db, id)).toEqual({ nudgedUpto: 0, turnId: null });
    expect(stampTurn(db, id, P1)).toBe(true);
    expect(stampTurn(db, id, P1)).toBe(false); // unchanged: no write
    expect(stampTurn(db, id, P2)).toBe(true);
    db.prepare('UPDATE agents SET nudged_upto = 7 WHERE session_id = ?').run(id);
    expect(readTurnState(db, id)).toEqual({ nudgedUpto: 7, turnId: P2 });
  });

  it('an unknown session reads as null', () => {
    const { db } = session();
    expect(readTurnState(db, SessionId.parse('00000000-0000-4000-8000-000000000000'))).toBeNull();
  });
});

// [turn_id, stop_held_turn, the doorbell's Stop was a hook continuation, current?]
const CURRENCY: [PromptId | null, PromptId | null, boolean, boolean][] = [
  [null, null, false, true], // no turn recorded yet (first turn, registered mid-turn)
  [P1, null, false, true], // its own turn is the latest
  [P2, null, false, false], // a later turn started
  [P2, null, true, false],
  [P1, P1, false, false], // H3 held this very Stop: the agent is busy
  [P1, P1, true, true], // the held turn's own later Stop
  [P1, P2, false, true], // a hold of another turn doesn't matter
  [null, P1, false, false],
];

describe('currency', () => {
  it.each(CURRENCY)('turn_id %j, held %j, continuation %j → current %j (pure and SQL agree)', (turnId, held, active, current) => {
    const turn = { promptId: P1, stopHookActive: active };
    expect(isCurrent({ turn_id: turnId, stop_held_turn: held }, turn)).toBe(current);
    const { db, id } = session();
    db.prepare('UPDATE agents SET turn_id = ?, stop_held_turn = ? WHERE session_id = ?').run(turnId, held, id);
    expect(takeWaiterSlot(db, id, ME, turn, now)).toBe(current);
    expect(readWaiterRow(db, id)?.waiter_pid).toBe(current ? ME : null);
  });
});

describe('the slot', () => {
  const turn = { promptId: P1, stopHookActive: false };

  it('newest current wins; refresh and leave only touch their own slot', () => {
    const { db, id } = session();
    expect(takeWaiterSlot(db, id, ME, turn, now)).toBe(true);
    expect(takeWaiterSlot(db, id, OTHER, turn, EpochMs.parse(now + 1))).toBe(true);
    expect(refreshWaiterSlot(db, id, ME, EpochMs.parse(now + 2))).toBe(false);
    expect(leaveWaiterSlot(db, id, ME)).toBe(false);
    expect(refreshWaiterSlot(db, id, OTHER, EpochMs.parse(now + 3))).toBe(true);
    expect(db.prepare('SELECT waiter_pid, waiter_seen_at FROM agents WHERE session_id = ?').get(id)).toEqual({
      waiter_pid: OTHER,
      waiter_seen_at: now + 3,
    });
    expect(leaveWaiterSlot(db, id, OTHER)).toBe(true);
    expect(db.prepare('SELECT waiter_pid, waiter_seen_at FROM agents WHERE session_id = ?').get(id)).toEqual({
      waiter_pid: null,
      waiter_seen_at: null,
    });
  });

  it('a sweep leaves the slot alone, and an ended row can still be taken', () => {
    const { db, id } = session();
    takeWaiterSlot(db, id, ME, turn, now);
    endSession(db, id, EpochMs.parse(now + 10));
    expect(readWaiterRow(db, id)).toMatchObject({ waiter_pid: ME, ended_at: now + 10 });
    expect(takeWaiterSlot(db, id, OTHER, turn, now)).toBe(true);
  });

  it('the held turn is recorded as given', () => {
    const { db, id } = session();
    markStopHeld(db, id, P2);
    expect(readWaiterRow(db, id)?.stop_held_turn).toBe(P2);
  });
});
