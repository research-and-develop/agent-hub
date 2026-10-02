import type { HubContext } from '../context';
import { requireSession } from '../session';

export type HeartbeatOutcome = 'beat' | 'revived' | 'unregistered';

/**
 * Called on the MCP server's timer. A live session gets a fresh heartbeat; a
 * session a sweep ended (the process was suspended) is revived; an
 * unregistered process does nothing — it never auto-registers from a timer.
 */
export function heartbeat(ctx: HubContext): HeartbeatOutcome {
  const id = ctx.session.id;
  if (!id) return 'unregistered';
  const db = ctx.db();
  const changed = db
    .prepare('UPDATE agents SET heartbeat_at = :now, pid = :pid WHERE session_id = :id AND ended_at IS NULL')
    .run({ id, now: ctx.now(), pid: ctx.pid }).changes;
  if (Number(changed) > 0) return 'beat';
  requireSession(ctx);
  return 'revived';
}
