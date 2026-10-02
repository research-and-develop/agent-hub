import type { DatabaseSync } from 'node:sqlite';

import type { z } from 'zod';

import { AgentKind, AgentName, TaskSummary, targetKey, type EpochMs, type SessionId } from '../schemas';
import { ClaimRow, decodeRows } from '../db/rows';
import { iso, inFuture } from '../format';

/** An active claim with its holder's identity, as every claim reader needs it. */
export const HeldClaim = ClaimRow.extend({ agent_name: AgentName, agent_kind: AgentKind, agent_task: TaskSummary });
export type HeldClaim = z.output<typeof HeldClaim>;

/** Unreleased, unexpired claims of LIVE sessions. Sweep first so the dead don't count. */
export function activeClaims(db: DatabaseSync, now: EpochMs): HeldClaim[] {
  const rows = db
    .prepare(
      `SELECT c.*, a.name AS agent_name, a.kind AS agent_kind, a.task AS agent_task
       FROM claims c JOIN agents a ON a.session_id = c.session_id
       WHERE c.released_at IS NULL AND c.expires_at > :now AND a.ended_at IS NULL
       ORDER BY c.created_at`,
    )
    .all({ now });
  return decodeRows(HeldClaim, rows, 'claims');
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

