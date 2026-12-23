/**
 * Questions that follow a name: open questions addressed to an ENDED session
 * that held the same name move to the session registering under it, so an
 * agent restarted under its name still gets asked. Notices do not follow;
 * they were FYIs to a session that is gone.
 *
 * Only explicit names in the same project carry questions over. A default
 * name (`name_auto`, J1) is handed out again to whoever comes next, and a
 * stranger must not receive someone else's questions; the same name in
 * another project is another agent. NULL projects never match.
 *
 * Runs inside register's transaction; the moved questions rewind the
 * caller's delivery cursors, so hooks show them again.
 */
import { z } from '../z';

import type { HubContext } from '../context';
import { decodeRows } from '../db/rows';
import { rewindCursors, seqBefore } from '../messages/cursors';
import { MessageSeq, type AgentName, type ProjectId, type SessionId } from '../schemas';

const Moved = z.object({ seq: MessageSeq });

export interface Heir {
  id: SessionId;
  name: AgentName;
  project: ProjectId | null;
  /** False for a default name the hub chose: it inherits nothing. */
  explicit: boolean;
}

export function inheritQuestions(ctx: HubContext, heir: Heir): number {
  if (!heir.explicit || heir.project === null) return 0;
  const db = ctx.db();
  const moved = decodeRows(
    Moved,
    db
      .prepare(
        `UPDATE messages SET to_session = :id
         WHERE to_session IN (
                 SELECT session_id FROM agents
                 WHERE name = :name AND ended_at IS NOT NULL AND coalesce(name_auto, 0) = 0 AND project = :project)
           AND from_session <> :id AND kind = 'question' AND closed_at IS NULL AND read_at IS NULL
           AND (wait_until IS NULL OR wait_until > :now)
         RETURNING rowid AS seq`,
      )
      .all({ id: heir.id, name: heir.name, project: heir.project, now: ctx.now() }),
    'messages',
  );
  if (moved.length === 0) return 0;
  const lowest = MessageSeq.parse(Math.min(...moved.map((m) => m.seq)));
  rewindCursors(db, heir.id, seqBefore(lowest));
  return moved.length;
}
