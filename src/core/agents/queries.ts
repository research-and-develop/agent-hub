import type { DatabaseSync } from 'node:sqlite';

import { AgentRow, decodeRow, decodeRows } from '../db/rows';
import type { AgentName, SessionId } from '../schemas';

export function getAgent(db: DatabaseSync, id: SessionId): AgentRow | null {
  const row = db.prepare('SELECT * FROM agents WHERE session_id = ?').get(id);
  return row ? decodeRow(AgentRow, row, 'agents') : null;
}

export function findLiveByName(db: DatabaseSync, name: AgentName): AgentRow | null {
  const row = db.prepare('SELECT * FROM agents WHERE name = ? AND ended_at IS NULL').get(name);
  return row ? decodeRow(AgentRow, row, 'agents') : null;
}

/** Rows not yet ended, by name. Not a liveness check: sweep first, or filter with `looksLive`. */
export function listLiveAgents(db: DatabaseSync): AgentRow[] {
  return decodeRows(AgentRow, db.prepare('SELECT * FROM agents WHERE ended_at IS NULL ORDER BY name').all(), 'agents');
}

/** Names of every session id given, live or not — for rendering messages. */
export function namesBySession(db: DatabaseSync, ids: SessionId[]): Map<SessionId, AgentRow> {
  const unique = [...new Set(ids)];
  const out = new Map<SessionId, AgentRow>();
  if (unique.length === 0) return out;
  const rows = db.prepare(`SELECT * FROM agents WHERE session_id IN (${unique.map(() => '?').join(',')})`).all(...unique);
  for (const row of decodeRows(AgentRow, rows, 'agents')) out.set(row.session_id, row);
  return out;
}
