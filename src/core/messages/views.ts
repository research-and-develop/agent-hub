/**
 * Rendering messages for an agent: gather the staleness facts for a batch
 * (names, claim state, git) once, then label and shape each message.
 *
 * Git is consulted only for OPEN messages with a path target and a sender
 * HEAD, and each (head, path) pair once per batch — a digest must stay
 * cheap enough to run on every tool call's inbox hint — and only when sender
 * and recipient share a project: the sender's HEAD means nothing in another
 * repo, and two sessions outside any repo share none.
 */
import { z } from '../z';

import { namesBySession } from '../agents/queries';
import { targetPath } from '../claims/overlap';
import type { HubContext } from '../context';
import { sameProject } from '../project';
import { decodeRows, type MessageRow } from '../db/rows';
import { ago, iso } from '../format';
import { ClaimId, EpochMs, messageSubject, targetKey, type DeliveryState, type MessageKind, type SessionId } from '../schemas';
import { deliveryState } from './staleness';

export interface MessageView {
  id: string;
  thread: string;
  from: string;
  to: string;
  kind: MessageKind;
  subject: string;
  about: string | null;
  sent: string;
  sentAt: string;
  state: DeliveryState;
  note: string | null;
  unread: boolean;
  /** An open question to you that someone is still waiting on. */
  waitingOnYou: boolean;
  waitUntil: string | null;
  inReplyTo: string | null;
}

export interface FullMessageView extends MessageView {
  body: string;
}

const ClaimState = z.object({ id: ClaimId, released_at: EpochMs.nullable(), expires_at: EpochMs });

/** Claim ids (among the rows' `about_claim_id`s) released or expired by `now`. */
export function releasedClaims(ctx: HubContext, rows: MessageRow[], now: number): Set<string> {
  const ids = [...new Set(rows.flatMap((r) => (r.about_claim_id ? [r.about_claim_id] : [])))];
  if (ids.length === 0) return new Set();
  const states = decodeRows(
    ClaimState,
    ctx.db().prepare(`SELECT id, released_at, expires_at FROM claims WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids),
    'claims',
  );
  return new Set(states.filter((c) => c.released_at !== null || c.expires_at <= now).map((c) => c.id));
}

export function buildViews(ctx: HubContext, rows: MessageRow[], me: SessionId): MessageView[] {
  const now = ctx.now();
  const agents = namesBySession(ctx.db(), rows.flatMap((r) => [r.from_session, r.to_session]));
  const released = releasedClaims(ctx, rows, now);
  const gitCache = new Map<string, number | null>();

  return rows.map((r) => {
    const path = r.about_key ? targetPath(r.about_key) : null;
    const sender = agents.get(r.from_session);
    const oneRepo = sameProject(sender?.project ?? null, agents.get(r.to_session)?.project ?? null);
    let commitsSince: number | null = null;
    if (r.closed_at === null && path && r.sender_head && oneRepo) {
      const cacheKey = `${r.sender_head}:${path}`;
      if (!gitCache.has(cacheKey)) gitCache.set(cacheKey, ctx.git.commitsTouchingSince(r.sender_head, [path]));
      commitsSince = gitCache.get(cacheKey) ?? null;
    }
    const staleness = deliveryState({
      kind: r.kind,
      closedReason: r.closed_reason,
      waitUntil: r.wait_until,
      now,
      senderEnded: sender?.ended_at != null,
      aboutClaimReleased: r.about_claim_id ? released.has(r.about_claim_id) : null,
      commitsSince,
      targetPath: path,
    });
    const toMe = r.to_session === me;
    return {
      id: r.id,
      thread: r.thread_id,
      from: sender?.name ?? '(unknown)',
      to: agents.get(r.to_session)?.name ?? '(unknown)',
      kind: r.kind,
      subject: messageSubject(r.body),
      about: r.about_key ? targetKey(r.about_key) : null,
      sent: ago(r.created_at, now),
      sentAt: iso(r.created_at),
      state: staleness.state,
      note: staleness.note,
      unread: toMe && r.read_at === null,
      waitingOnYou: toMe && r.kind === 'question' && ['live', 'changed-since', 'obsolete'].includes(staleness.state),
      waitUntil: r.wait_until === null ? null : iso(r.wait_until),
      inReplyTo: r.reply_to,
    };
  });
}

export function buildFullViews(ctx: HubContext, rows: MessageRow[], me: SessionId): FullMessageView[] {
  const views = buildViews(ctx, rows, me);
  return views.map((v, i) => ({ ...v, body: rows[i]?.body ?? '' }));
}
