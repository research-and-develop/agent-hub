/**
 * Names a live session was renamed from (`former_names`, migration 006).
 * Other agents have the old name in their context, so it keeps leading to the
 * session for as long as that lives, and no new session gets it as a default
 * name meanwhile (`defaultName.ts`). A session that takes the name by choice
 * gets it, and the old link ends.
 *
 * Plain statements, no transaction of their own: `passName` belongs in the one
 * that writes the new name.
 */
import type { DatabaseSync } from 'node:sqlite';

import { AgentRow, decodeRow } from '../db/rows';
import type { AgentName, SessionId } from '../schemas';
import { findLiveByName } from './queries';

/**
 * `session` is called `name` from now on, and was called `before` (null: it
 * just joined). Call it after its row has the new name: whoever holds `before`
 * then is another session, and the name is that one's.
 */
export function passName(db: DatabaseSync, session: SessionId, name: AgentName, before: AgentName | null): void {
  db.prepare('DELETE FROM former_names WHERE name = ?').run(name);
  if (before === null || before === name) return;
  db.prepare(
    `INSERT INTO former_names (name, session_id)
     SELECT :before, :session WHERE NOT EXISTS (SELECT 1 FROM agents WHERE name = :before AND ended_at IS NULL)
     ON CONFLICT (name) DO UPDATE SET session_id = excluded.session_id`,
  ).run({ before, session });
}

export interface NamedAgent {
  agent: AgentRow;
  /** Found by a name it had before: it is called something else now. */
  former: boolean;
}

/** Who a name leads to: the live session that has it, else the live one that had it last. */
export function findByAnyName(db: DatabaseSync, name: AgentName): NamedAgent | null {
  const agent = findLiveByName(db, name);
  if (agent) return { agent, former: false };
  const row = db
    .prepare('SELECT a.* FROM former_names f JOIN agents a ON a.session_id = f.session_id WHERE f.name = ? AND a.ended_at IS NULL')
    .get(name);
  return row ? { agent: decodeRow(AgentRow, row, 'agents'), former: true } : null;
}
