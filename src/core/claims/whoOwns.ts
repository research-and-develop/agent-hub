/**
 * who_owns / check_conflicts — read-only, usable without registering (the
 * CLI uses them too). When nothing is claimed, who_owns lists the live
 * agents and their tasks, so the caller can still pick the right one to ask.
 */
import { sweepDeadSessions } from '../agents/liveness';
import { listLiveAgents } from '../agents/queries';
import type { HubContext } from '../context';
import { targetKey, type ClaimTarget } from '../schemas';
import { targetsOverlap } from './overlap';
import { activeClaims, ownerView, type OwnerView } from './queries';

export interface WhoOwnsResult {
  target: string;
  owners: OwnerView[];
  /** Present when nobody has claimed it: who is around to ask. */
  liveAgents?: { name: string; task: string; you: boolean }[];
  hint: string;
}

export function whoOwns(ctx: HubContext, target: ClaimTarget): WhoOwnsResult {
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const me = ctx.session.id;
  const owners = activeClaims(db, now)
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
  const liveAgents = listLiveAgents(db).map((a) => ({ name: a.name, task: a.task, you: a.session_id === me }));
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
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const me = ctx.session.id;
  const others = activeClaims(db, now).filter((c) => c.session_id !== me);
  const report: ConflictReport = { conflicts: [], clear: [] };
  for (const t of targets) {
    const owners = others.filter((c) => targetsOverlap(c.target_key, t)).map((c) => ownerView(c, now, me));
    if (owners.length) report.conflicts.push({ target: targetKey(t), owners });
    else report.clear.push(targetKey(t));
  }
  return report;
}
