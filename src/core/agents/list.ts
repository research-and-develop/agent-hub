import { activeClaims } from '../claims/queries';
import type { HubContext } from '../context';
import { ago } from '../format';
import { targetKey } from '../schemas';
import type { AgentRow } from '../db/rows';
import { sweepDeadSessions } from './liveness';
import { AUTO_TASK } from './register';
import { listLiveAgents } from './queries';

export interface AgentView {
  name: string;
  kind: string;
  task: string;
  branch: string | null;
  worktree: string;
  delivery: string;
  /** When a hook last reported in for this session ("2m ago"), or null if none ever did. */
  lastHook: string | null;
  /** A Claude Code session that has acted for 15+ minutes without one hook run: hooks aren't installed here. */
  hooksNeverRan: boolean;
  started: string;
  lastSeen: string;
  claims: string[];
  you: boolean;
}

export const HOOKS_EXPECTED_AFTER_MS = 15 * 60_000;

/**
 * Only a session that has done something in a turn is flagged: an agent that
 * called a tool fires PostToolUse within seconds. A session AGENT_HUB_NAME
 * registered at start and that never described its task may just be idle.
 */
function hooksNeverRan(a: AgentRow, now: number): boolean {
  return a.kind === 'claude-code' && a.hook_seen_at === null && a.task !== AUTO_TASK && now - a.started_at >= HOOKS_EXPECTED_AFTER_MS;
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
    lastHook: a.hook_seen_at === null ? null : ago(a.hook_seen_at, now),
    hooksNeverRan: hooksNeverRan(a, now),
    started: ago(a.started_at, now),
    lastSeen: ago(a.heartbeat_at, now),
    claims: claims.filter((c) => c.session_id === a.session_id).map((c) => targetKey(c.target_key)),
    you: a.session_id === ctx.session.id,
  }));
}
