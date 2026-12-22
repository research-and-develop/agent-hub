/**
 * claim / release. Claims are advisory: the hub refuses an overlapping claim
 * (naming the holder, so the caller can ask), unless the caller confirms its
 * change is independent with `allowOverlap`. Re-claiming a target you hold
 * renews it (new reason, new expiry) instead of stacking a second row.
 *
 * File, dir and symbol claims belong to the claimer's project (copied from its
 * agent row, fixed at registration) and only meet claims of that project;
 * resource claims are machine-wide (project NULL).
 */
import { sweepDeadSessions } from '../agents/liveness';
import type { HubContext } from '../context';
import { withImmediateTx } from '../db/tx';
import { HubError } from '../errors';
import { iso, inFuture } from '../format';
import {
  ClaimTargetString,
  DEFAULT_CLAIM_TTL_MS,
  EpochMs,
  newClaimId,
  targetKey,
  type ClaimInput,
  type ReleaseInput,
} from '../schemas';
import { requireSession } from '../session';
import { targetsOverlap } from './overlap';
import { activeClaims, ownerView, requireProjectForPaths, type OwnerView } from './queries';
import { TOOL } from '../toolNames';

export interface ClaimResult {
  claim: string;
  reason: string;
  expires: string;
  expiresAt: string;
  renewed: boolean;
  /** Overlaps you accepted with allowOverlap. */
  overlapping: OwnerView[];
}

function conflictMessage(key: string, owners: OwnerView[]): string {
  const list = owners.map((o) => `${o.agent} holds ${o.claim} ("${o.reason}", expires ${o.expires})`).join('; ');
  return `${key} overlaps another agent's claim: ${list}. Ask them first (${TOOL.send}/${TOOL.ask}), or pass allowOverlap: true if your change is independent of theirs.`;
}

export function claimTarget(ctx: HubContext, input: ClaimInput): ClaimResult {
  const me = requireSession(ctx);
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  requireProjectForPaths(TOOL.claim, me.project, [input.target]);
  const key = targetKey(input.target);
  const expiresAt = EpochMs.parse(now + (input.ttl ?? DEFAULT_CLAIM_TTL_MS));

  return withImmediateTx(db, () => {
    const active = activeClaims(db, now, me.project);
    const others = active
      .filter((c) => c.session_id !== me.session_id && targetsOverlap(c.target_key, input.target))
      .map((c) => ownerView(c, now, me.session_id));
    // Refuse BEFORE any write: a refusal after one would still commit it.
    if (others.length > 0 && input.allowOverlap !== true) {
      throw new HubError('CONFLICT', conflictMessage(key, others), { owners: others });
    }

    // My own lapsed claim on the same key would block the unique index.
    db.prepare(
      `UPDATE claims SET released_at = :now
       WHERE session_id = :me AND target_key = :key AND released_at IS NULL AND expires_at <= :now`,
    ).run({ me: me.session_id, key, now });

    const renewed = Number(
      db
        .prepare(
          `UPDATE claims SET reason = :reason, expires_at = :expires
           WHERE session_id = :me AND target_key = :key AND released_at IS NULL`,
        )
        .run({ me: me.session_id, key, reason: input.reason, expires: expiresAt }).changes,
    );
    if (renewed === 0) {
      db.prepare(
        `INSERT INTO claims (id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at, project)
         VALUES (:id, :me, :key, :kind, :path, :reason, :now, :expires, :project)`,
      ).run({
        id: newClaimId(),
        me: me.session_id,
        key: ClaimTargetString.encode(input.target),
        kind: input.target.kind,
        path: input.target.kind === 'resource' ? null : input.target.path,
        reason: input.reason,
        now,
        expires: expiresAt,
        project: input.target.kind === 'resource' ? null : me.project,
      });
    }
    return {
      claim: key,
      reason: input.reason,
      expires: inFuture(expiresAt, now),
      expiresAt: iso(expiresAt),
      renewed: renewed > 0,
      overlapping: others,
    };
  });
}

export function releaseClaims(ctx: HubContext, input: ReleaseInput): { released: string[] } {
  const me = requireSession(ctx);
  const db = ctx.db();
  const now = ctx.now();
  // node:sqlite rejects unknown named parameters, so each shape binds exactly its own.
  const scope: { where: string; params: Record<string, string> } = input.target
    ? { where: 'session_id = :me AND released_at IS NULL AND target_key = :key', params: { me: me.session_id, key: targetKey(input.target) } }
    : { where: 'session_id = :me AND released_at IS NULL', params: { me: me.session_id } };
  return withImmediateTx(db, () => {
    const released = db
      .prepare(`SELECT target_key FROM claims WHERE ${scope.where} ORDER BY target_key`)
      .all(scope.params)
      .map((r) => String((r as { target_key: unknown }).target_key));
    db.prepare(`UPDATE claims SET released_at = :now WHERE ${scope.where}`).run({ ...scope.params, now });
    return { released };
  });
}
