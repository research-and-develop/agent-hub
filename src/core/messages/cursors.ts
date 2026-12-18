/**
 * Delivery cursors: per session, the highest message position (rowid, `seq`)
 * already handled for one purpose.
 *
 *   nudged_upto     shown in-turn by a hook (the doorbell skips these)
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

import { MessageSeq, type SessionId } from '../schemas';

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

/** The position just before `seq`: rewinding to it makes `seq` unhandled again. */
export const seqBefore = (seq: MessageSeq): MessageSeq => MessageSeq.parse(Math.max(seq - 1, 0));
