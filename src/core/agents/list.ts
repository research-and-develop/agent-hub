/**
 * hub_list_agents / `hub agents`: who is live on this machine. This
 * project's agents come first, in full (claims, delivery, hooks); every other
 * agent is one line (name, project, task), so the list stays short with many
 * projects open. A caller outside any repo has no "this project" group.
 */
import { allActiveClaims } from '../claims/queries';
import type { HubContext } from '../context';
import { ago } from '../format';
import { projectDisplayName, sameProject } from '../project';
import { targetKey, type ListScope, type ProjectId } from '../schemas';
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
  /** A Claude Code or Codex session that has acted for 15+ minutes without one hook run: hooks aren't installed here, or not approved. */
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
 * registered at start and that never described its task may just be idle. Codex
 * joins at its first call, so without a hook run that was a tool call: it has acted.
 */
function hooksNeverRan(a: AgentRow, now: number): boolean {
  const acted = a.kind === 'codex' || (a.kind === 'claude-code' && a.task !== AUTO_TASK);
  return acted && a.hook_seen_at === null && now - a.started_at >= HOOKS_EXPECTED_AFTER_MS;
}

export interface AgentListing {
  /** This project's display name; null when the caller is in no repo. */
  project: string | null;
  /** This project's live agents, in full. */
  agents: AgentView[];
  /** Scope "all": every other live agent, one line each, grouped by project. */
  otherProjects?: string[];
}

/** Task text in a one-line entry is cut here. */
export const OTHER_TASK_MAX = 60;
export const NO_PROJECT = '(no repo)';

const cut = (text: string, max: number) => ([...text].length <= max ? text : `${[...text].slice(0, max - 1).join('')}…`);

/** Who is live right now: this project's agents with what each claimed, then the rest one line each. */
export function listAgents(ctx: HubContext, scope: ListScope = 'all'): AgentListing {
  sweepDeadSessions(ctx);
  const db = ctx.db();
  const now = ctx.now();
  const mine = ctx.project();
  const live = listLiveAgents(db);
  const here = live.filter((a) => sameProject(a.project, mine));
  const listing: AgentListing = { project: mine === null ? null : projectDisplayName(mine), agents: views(ctx, here, now) };
  if (scope === 'project') return listing;
  const names = new Map<ProjectId, string>();
  const label = (p: ProjectId | null) => {
    if (p === null) return NO_PROJECT;
    let name = names.get(p);
    if (name === undefined) names.set(p, (name = projectDisplayName(p)));
    return name;
  };
  listing.otherProjects = live
    .filter((a) => !sameProject(a.project, mine))
    .map((a) => ({ a, project: label(a.project) }))
    .sort((x, y) => x.project.localeCompare(y.project) || x.a.name.localeCompare(y.a.name))
    .map(({ a, project }) => `${a.name}${a.session_id === ctx.session.id ? ' (you)' : ''} — ${project} — ${cut(a.task, OTHER_TASK_MAX)}`);
  return listing;
}

function views(ctx: HubContext, agents: AgentRow[], now: number): AgentView[] {
  const claims = agents.length === 0 ? [] : allActiveClaims(ctx.db(), ctx.now());
  return agents.map((a) => ({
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
