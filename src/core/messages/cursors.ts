/**
 * Delivery cursors: per session, the highest message position (rowid, `seq`)
 * already handled for one purpose.
 *
 *   nudged_upto     shown in a turn, by a hook or by hub_inbox (the doorbell skips these)
 *   stop_held_upto  already held a Stop for
 *
 * A NULL cursor reads as 0. Several hook processes of one agent can race, so
 * a cursor only moves through the guarded `advanceCursor`: the update applies
 * only if the cursor still holds the value the caller read, and only the
 * caller whose update changed the row acts on it (injects, holds the Stop).
 * Rewinds only lower a cursor and leave NULL alone.
 *
 * They run plain statements and open no transaction of their own, so they
 * are safe inside the caller's `withImmediateTx` (no nesting).
 */
import type { DatabaseSync } from 'node:sqlite';

import { MessageSeq, type MessageId, type SessionId } from '../schemas';

export const CURSOR_NAMES = ['nudged_upto', 'stop_held_upto'] as const;
export type CursorName = (typeof CURSOR_NAMES)[number];

// Column names come from this fixed map only, never from a caller's string.
const COLUMN: Record<CursorName, string> = { nudged_upto: 'nudged_upto', stop_held_upto: 'stop_held_upto' };

/** The cursor's value (NULL → 0), or null when the session doesn't exist. */
export function readCursor(db: DatabaseSync, session: SessionId, name: CursorName): MessageSeq | null {
  const row = db.prepare(`SELECT coalesce(${COLUMN[name]}, 0) AS seq FROM agents WHERE session_id = ?`).get(session) as
    | { seq: unknown }
    | undefined;
  return row ? MessageSeq.parse(row.seq) : null;
}

/**
 * Move the cursor from `seen` (what the caller read) forward to `to`. True
 * only for the one caller whose update applied; false if another process
 * moved it first, if `to` is not past `seen`, or if the session is gone.
 */
export function advanceCursor(db: DatabaseSync, session: SessionId, name: CursorName, seen: MessageSeq, to: MessageSeq): boolean {
  if (to <= seen) return false;
  const col = COLUMN[name];
  const changed = db
    .prepare(`UPDATE agents SET ${col} = :to WHERE session_id = :session AND coalesce(${col}, 0) = :seen`)
    .run({ session, seen, to }).changes;
  return Number(changed) === 1;
}

/**
 * The agent has just been shown exactly these messages in a turn: move
 * `nudged_upto` past them, so no digest repeats them and no doorbell wakes it
 * for them. One that arrived since is not among them and stays new. Never lowers it.
 */
export function markShown(db: DatabaseSync, session: SessionId, ids: readonly MessageId[]): void {
  if (ids.length === 0) return;
  db.prepare(
    `UPDATE agents SET nudged_upto = max(coalesce(nudged_upto, 0), (SELECT coalesce(max(rowid), 0) FROM messages WHERE id IN (${ids.map(() => '?').join(',')})))
     WHERE session_id = ?`,
  ).run(...ids, session);
}

/** Lower each named cursor to at most `to`; a NULL cursor stays NULL. */
export function rewindCursors(
  db: DatabaseSync,
  session: SessionId,
  to: MessageSeq,
  names: readonly CursorName[] = CURSOR_NAMES,
): void {
  for (const name of names) {
    const col = COLUMN[name];
    db.prepare(`UPDATE agents SET ${col} = min(${col}, :to) WHERE session_id = :session AND ${col} IS NOT NULL`).run({
      session,
      to,
    });
  }
}

/** The position of the newest message in the hub, whoever it is for; 0 when there is none. */
export function lastPosition(db: DatabaseSync): MessageSeq {
  const row = db.prepare('SELECT coalesce(max(rowid), 0) AS seq FROM messages').get() as { seq: unknown } | undefined;
  return MessageSeq.parse(row?.seq);
}

/** The position just before `seq`: rewinding to it makes `seq` unhandled again. */
export const seqBefore = (seq: MessageSeq): MessageSeq => MessageSeq.parse(Math.max(seq - 1, 0));
