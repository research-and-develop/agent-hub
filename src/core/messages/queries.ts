import type { DatabaseSync } from 'node:sqlite';

import { MessageRow, decodeRow, decodeRows } from '../db/rows';
import type { MessageId, SessionId } from '../schemas';

export function getMessage(db: DatabaseSync, id: MessageId): MessageRow | null {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  return row ? decodeRow(MessageRow, row, 'messages') : null;
}

/** Messages `me` is a party to, among `ids`. Foreign ids are simply absent. */
export function messagesForParty(db: DatabaseSync, me: SessionId, ids: MessageId[]): MessageRow[] {
  if (ids.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE (to_session = ? OR from_session = ?) AND id IN (${ids.map(() => '?').join(',')})
       ORDER BY created_at`,
    )
    .all(me, me, ...ids);
  return decodeRows(MessageRow, rows, 'messages');
}

/** Addressed to `me` and not yet seen, or still open. The inbox's raw material. */
export function inboxRows(db: DatabaseSync, me: SessionId): MessageRow[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE to_session = ? AND (read_at IS NULL OR closed_at IS NULL) ORDER BY created_at')
    .all(me);
  return decodeRows(MessageRow, rows, 'messages');
}

/** Questions `me` sent that nobody has closed yet. */
export function openQuestionsFrom(db: DatabaseSync, me: SessionId): MessageRow[] {
  const rows = db
    .prepare("SELECT * FROM messages WHERE from_session = ? AND kind = 'question' AND closed_at IS NULL ORDER BY created_at")
    .all(me);
  return decodeRows(MessageRow, rows, 'messages');
}

export function markRead(db: DatabaseSync, me: SessionId, ids: MessageId[], now: number): void {
  if (ids.length === 0) return;
  db.prepare(
    `UPDATE messages SET read_at = ? WHERE to_session = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
  ).run(now, me, ...ids);
}
