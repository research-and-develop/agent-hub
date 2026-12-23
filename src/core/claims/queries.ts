import type { DatabaseSync } from 'node:sqlite';

import type { z } from '../z';

import { HubError } from '../errors';
import { AgentKind, AgentName, TaskSummary, targetKey, type ClaimTarget, type EpochMs, type ProjectId, type SessionId } from '../schemas';
import { ClaimRow, decodeRows } from '../db/rows';
import { iso, inFuture } from '../format';

/** An active claim with its holder's identity, as every claim reader needs it. */
export const HeldClaim = ClaimRow.extend({ agent_name: AgentName, agent_kind: AgentKind, agent_task: TaskSummary });
export type HeldClaim = z.output<typeof HeldClaim>;

const ACTIVE = `SELECT c.*, a.name AS agent_name, a.kind AS agent_kind, a.task AS agent_task
       FROM claims c JOIN agents a ON a.session_id = c.session_id
       WHERE c.released_at IS NULL AND c.expires_at > :now AND a.ended_at IS NULL`;

/**
 * Unreleased, unexpired claims of LIVE sessions that matter to `project`:
 * its file/dir/symbol claims and every resource claim (machine-wide). A null
 * project (no repo) sees resource claims only; NULL never equals NULL here.
 * Sweep first so the dead don't count.
 */
export function activeClaims(db: DatabaseSync, now: EpochMs, project: ProjectId | null): HeldClaim[] {
  const rows = db
    .prepare(`${ACTIVE} AND (c.target_kind = 'resource' OR c.project = :project) ORDER BY c.created_at`)
    .all({ now, project });
  return decodeRows(HeldClaim, rows, 'claims');
}

/** Every active claim on the machine, for listings that show each agent's own claims. */
export function allActiveClaims(db: DatabaseSync, now: EpochMs): HeldClaim[] {
  return decodeRows(HeldClaim, db.prepare(`${ACTIVE} ORDER BY c.created_at`).all({ now }), 'claims');
}

/** Path targets are relative to a worktree: without a project there is nothing to resolve them against. */
export function requireProjectForPaths(tool: string, project: ProjectId | null, targets: ClaimTarget[]): void {
  if (project !== null) return;
  const paths = targets.filter((t) => t.kind !== 'resource').map(targetKey);
  if (paths.length === 0) return;
  throw new HubError(
    'NOT_A_GIT_REPO',
    `${tool} needs a git repository for path targets (${paths.join(', ')}): this session isn't in one. Resource targets (res:port/3000, res:db/name) work anywhere.`,
    { paths },
  );
}

export interface OwnerView {
  agent: string;
  kind: string;
  task: string;
  claim: string;
  reason: string;
  expires: string;
  expiresAt: string;
  you: boolean;
}

export function ownerView(c: HeldClaim, now: number, me: SessionId | null): OwnerView {
  return {
    agent: c.agent_name,
    kind: c.agent_kind,
    task: c.agent_task,
    claim: targetKey(c.target_key),
    reason: c.reason,
    expires: inFuture(c.expires_at, now),
    expiresAt: iso(c.expires_at),
    you: c.session_id === me,
  };
}

