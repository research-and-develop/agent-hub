import { activeClaims } from '../claims/queries';
import type { HubContext } from '../context';
import { ago } from '../format';
import { targetKey } from '../schemas';
import { sweepDeadSessions } from './liveness';
import { listLiveAgents } from './queries';

export interface AgentView {
  name: string;
  kind: string;
  task: string;
  branch: string | null;
  worktree: string;
  delivery: string;
  started: string;
  lastSeen: string;
  claims: string[];
  you: boolean;
}

/** Who is live right now, what each is on, and what each has claimed. */
export function listAgents(ctx: HubContext): AgentView[] {
  sweepDeadSessions(ctx);
  const db = ctx.db();
  const now = ctx.now();
  const claims = activeClaims(db, now);
  return listLiveAgents(db).map((a) => ({
    name: a.name,
    kind: a.kind,
    task: a.task,
    branch: a.branch,
    worktree: a.worktree,
    delivery: a.delivery,
    started: ago(a.started_at, now),
    lastSeen: ago(a.heartbeat_at, now),
    claims: claims.filter((c) => c.session_id === a.session_id).map((c) => targetKey(c.target_key)),
    you: a.session_id === ctx.session.id,
  }));
}
