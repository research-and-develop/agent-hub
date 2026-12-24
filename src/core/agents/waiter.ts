/**
 * The waiter slot (`agents.waiter_pid`, `waiter_seen_at`): at most one live
 * doorbell per session. A doorbell is started by one turn's Stop and stays
 * **current** while no later turn has started (`turn_id` is NULL or its own
 * turn) and the turn-end hook didn't hold that very Stop (`stop_held_turn`,
 * unless the Stop was already a hook-driven continuation). One started with
 * the session, before any turn (`promptId` null), stays current until the
 * first turn shows up in either column. Only a current
 * doorbell may take the slot, so a late-starting outdated one can never
 * push out the current one.
 *
 * `hub wait` never uses the slot. `endSession` leaves these columns alone,
 * so a sweep (laptop sleep) doesn't take the slot from a waiting doorbell.
 * Plain statements, no transaction of their own.
 */
import type { DatabaseSync } from 'node:sqlite';

import { z } from '../z';

import { decodeRow } from '../db/rows';
import { AgentName, EpochMs, MessageSeq, Pid, PromptId, SessionId } from '../schemas';

/** How often a waiting doorbell refreshes `waiter_seen_at` (delivery counts it live for 2 min). */
export const WAITER_REFRESH_MS = 30_000;

/** The turn a doorbell belongs to: its Stop's id, and whether that Stop was a hook-driven continuation. */
export interface WaiterTurn {
  /** null: it started with the session, before its first turn. */
  promptId: PromptId | null;
  stopHookActive: boolean;
}

export const WaiterRow = z.object({
  session_id: SessionId,
  name: AgentName,
  /** The MCP server's pid. */
  pid: Pid,
  ended_at: EpochMs.nullable(),
  waiter_pid: Pid.nullable(),
  turn_id: PromptId.nullable(),
  stop_held_turn: PromptId.nullable(),
  nudged_upto: MessageSeq,
  stop_held_upto: MessageSeq,
});
export type WaiterRow = z.output<typeof WaiterRow>;

export function readWaiterRow(db: DatabaseSync, session: SessionId): WaiterRow | null {
  const raw = db
    .prepare(
      `SELECT session_id, name, pid, ended_at, waiter_pid, turn_id, stop_held_turn,
              coalesce(nudged_upto, 0) AS nudged_upto, coalesce(stop_held_upto, 0) AS stop_held_upto
       FROM agents WHERE session_id = ?`,
    )
    .get(session);
  return raw ? decodeRow(WaiterRow, raw, 'agents') : null;
}

/** The currency rule on a row read (the same rule `takeWaiterSlot` applies in SQL). */
export function isCurrent(row: Pick<WaiterRow, 'turn_id' | 'stop_held_turn'>, turn: WaiterTurn): boolean {
  if (turn.promptId === null) return row.turn_id === null && row.stop_held_turn === null;
  const later = row.turn_id !== null && row.turn_id !== turn.promptId;
  const heldThisStop = row.stop_held_turn === turn.promptId && !turn.stopHookActive;
  return !later && !heldThisStop;
}

/** Take the slot for `me` if this doorbell is current. False: outdated (or no such session); leave. */
export function takeWaiterSlot(db: DatabaseSync, session: SessionId, me: Pid, turn: WaiterTurn, now: EpochMs): boolean {
  const changed = db
    .prepare(
      `UPDATE agents SET waiter_pid = :me, waiter_seen_at = :now
       WHERE session_id = :session AND (turn_id IS NULL OR turn_id = :turn)
         AND (stop_held_turn IS NULL OR :active = 1 OR (:turn IS NOT NULL AND stop_held_turn <> :turn))`,
    )
    .run({ session, me, now, turn: turn.promptId, active: turn.stopHookActive ? 1 : 0 }).changes;
  return Number(changed) === 1;
}

/** Refresh `waiter_seen_at` while the slot is still `me`'s. False: it isn't. */
export function refreshWaiterSlot(db: DatabaseSync, session: SessionId, me: Pid, now: EpochMs): boolean {
  const changed = db
    .prepare('UPDATE agents SET waiter_seen_at = :now WHERE session_id = :session AND waiter_pid = :me')
    .run({ session, me, now }).changes;
  return Number(changed) === 1;
}

/** Give the slot up, only if it is still `me`'s. */
export function leaveWaiterSlot(db: DatabaseSync, session: SessionId, me: Pid): boolean {
  const changed = db
    .prepare('UPDATE agents SET waiter_pid = NULL, waiter_seen_at = NULL WHERE session_id = :session AND waiter_pid = :me')
    .run({ session, me }).changes;
  return Number(changed) === 1;
}
