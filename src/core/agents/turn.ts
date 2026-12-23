/**
 * Turn identity (migration 003): which turn of a session a hook saw last,
 * and which turn's Stop the turn-end hook held. The harness names its turns
 * (Claude Code: `prompt_id`, shared by every hook payload of one turn); core
 * only stores and compares the ids.
 *
 * Plain statements, no transaction of their own: safe inside the caller's
 * `withImmediateTx`.
 */
import type { DatabaseSync } from 'node:sqlite';

import { z } from '../z';

import { decodeRow } from '../db/rows';
import { MessageSeq, PromptId, type SessionId } from '../schemas';

const TurnStateRow = z.object({ seq: MessageSeq, turn_id: PromptId.nullable() });

export interface TurnState {
  /** `nudged_upto` (NULL → 0). */
  nudgedUpto: MessageSeq;
  turnId: PromptId | null;
}

/** The in-turn hook's one read: its cursor and the latest turn seen. null for an unknown session. */
export function readTurnState(db: DatabaseSync, session: SessionId): TurnState | null {
  const raw = db.prepare('SELECT coalesce(nudged_upto, 0) AS seq, turn_id FROM agents WHERE session_id = ?').get(session);
  if (!raw) return null;
  const row = decodeRow(TurnStateRow, raw, 'agents');
  return { nudgedUpto: row.seq, turnId: row.turn_id };
}

/** Record that `turn` is the session's latest turn. True when it changed the row. */
export function stampTurn(db: DatabaseSync, session: SessionId, turn: PromptId): boolean {
  const changed = db
    .prepare('UPDATE agents SET turn_id = :turn WHERE session_id = :session AND turn_id IS NOT :turn')
    .run({ session, turn }).changes;
  return Number(changed) === 1;
}

/** Record that the turn-end hook held `turn`'s Stop (call in the hold's transaction). */
export function markStopHeld(db: DatabaseSync, session: SessionId, turn: PromptId): void {
  db.prepare('UPDATE agents SET stop_held_turn = :turn WHERE session_id = :session').run({ session, turn });
}
