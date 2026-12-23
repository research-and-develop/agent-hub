import { borrowsSession, type HubContext } from '../context';
import { requireSession } from '../session';
import { linkHarness, needsHarnessLink } from './harness';
import { getAgent } from './queries';

export type HeartbeatOutcome = 'beat' | 'revived' | 'unregistered' | 'not-ours';

/**
 * Called on the MCP server's timer. A live session gets a fresh heartbeat; a
 * session a sweep ended (the process was suspended) is revived; an
 * unregistered process does nothing — it never auto-registers from a timer.
 * A session left without its harness link (another live server held the
 * pid) retries the link on each beat. A row that holds another process's pid is
 * left alone: a subagent's process only borrows it, or a newer process of the
 * same thread took it over.
 */
export function heartbeat(ctx: HubContext): HeartbeatOutcome {
  const id = ctx.session.id;
  if (!id) return 'unregistered';
  if (borrowsSession(ctx.session)) return 'not-ours';
  const db = ctx.db();
  const changed = db
    .prepare('UPDATE agents SET heartbeat_at = :now WHERE session_id = :id AND pid = :pid AND ended_at IS NULL')
    .run({ id, now: ctx.now(), pid: ctx.pid }).changes;
  if (Number(changed) > 0) {
    if (needsHarnessLink(ctx.session)) linkHarness(ctx);
    return 'beat';
  }
  const row = getAgent(db, id);
  if (row && row.pid !== ctx.pid) return 'not-ours';
  requireSession(ctx);
  return 'revived';
}
