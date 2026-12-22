/**
 * who_owns / check_conflicts — read-only, usable without registering (the
 * CLI uses them too). When nothing is claimed, who_owns lists the live
 * agents and their tasks, so the caller can still pick the right one to ask.
 *
 * Scoped to the caller's project (this process's cwd): path targets meet only
 * that project's claims, and need one; resource targets are machine-wide.
 */
import { sweepDeadSessions } from '../agents/liveness';
import { listLiveAgents } from '../agents/queries';
import type { HubContext } from '../context';
import { sameProject } from '../project';
import { targetKey, type ClaimTarget } from '../schemas';
import { TOOL } from '../toolNames';
import { targetsOverlap } from './overlap';
import { activeClaims, ownerView, requireProjectForPaths, type OwnerView } from './queries';

export interface WhoOwnsResult {
  target: string;
  owners: OwnerView[];
  /** Present when nobody has claimed it: who is around to ask. */
  liveAgents?: { name: string; task: string; you: boolean }[];
  hint: string;
}

/** `label`: how errors name the caller (the CLI isn't the MCP tool). */
export function whoOwns(ctx: HubContext, target: ClaimTarget, label: string = TOOL.whoOwns): WhoOwnsResult {
  const project = ctx.project();
  requireProjectForPaths(label, project, [target]);
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const me = ctx.session.id;
  const owners = activeClaims(db, now, project)
    .filter((c) => targetsOverlap(c.target_key, target))
    .map((c) => ownerView(c, now, me));
  const key = targetKey(target);
  if (owners.length > 0) {
    const names = [...new Set(owners.filter((o) => !o.you).map((o) => o.agent))];
    return {
      target: key,
      owners,
      hint: names.length ? `Ask ${names.join(' or ')} before touching ${key}.` : `Only you hold claims overlapping ${key}.`,
    };
  }
  // A path is this project's business; a resource (a port, a database) is anyone's on the machine.
  const liveAgents = listLiveAgents(db)
    .filter((a) => target.kind === 'resource' || sameProject(a.project, project))
    .map((a) => ({ name: a.name, task: a.task, you: a.session_id === me }));
  return {
    target: key,
    owners,
    liveAgents,
    hint: liveAgents.some((a) => !a.you)
      ? `Nobody has claimed ${key}. If it looks like someone's work in progress, ask the agent whose task fits.`
      : `Nobody has claimed ${key}, and no other agent is live.`,
  };
}

export interface ConflictReport {
  conflicts: { target: string; owners: OwnerView[] }[];
  clear: string[];
}

/** Which of `targets` overlap OTHER agents' claims — run before starting work. */
export function checkConflicts(ctx: HubContext, targets: ClaimTarget[]): ConflictReport {
  const project = ctx.project();
  requireProjectForPaths(TOOL.checkConflicts, project, targets);
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const me = ctx.session.id;
  const others = activeClaims(db, now, project).filter((c) => c.session_id !== me);
  const report: ConflictReport = { conflicts: [], clear: [] };
  for (const t of targets) {
    const owners = others.filter((c) => targetsOverlap(c.target_key, t)).map((c) => ownerView(c, now, me));
    if (owners.length) report.conflicts.push({ target: targetKey(t), owners });
    else report.clear.push(targetKey(t));
  }
  return report;
}
