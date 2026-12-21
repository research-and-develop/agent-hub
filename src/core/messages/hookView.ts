/**
 * Messages as a hook shows them: unread, open messages to one session past a
 * cursor, labelled for staleness WITHOUT git (a hook runs on every tool call
 * and must never spawn a process) and without sweeping (hooks read liveness,
 * never write it). Sender liveness uses the sweep's own rule, read-only.
 */
import { STALE_AFTER_MS } from '../agents/liveness';
import { namesBySession } from '../agents/queries';
import type { HubContext } from '../context';
import { MESSAGE_WITH_SEQ_COLUMNS, SeqMessageRow, decodeRows } from '../db/rows';
import { messageSubject, type AgentName, type DeliveryState, type MessageId, type MessageKind, type MessageSeq, type SessionId } from '../schemas';
import { deliveryState } from './staleness';
import { releasedClaims } from './views';

export interface HookMessage {
  seq: MessageSeq;
  id: MessageId;
  /** null when the sender's row is gone (never happens today; rows are kept). */
  from: AgentName | null;
  kind: MessageKind;
  /** The body's first line, raw: frame it before showing it (adapters/claude/output.ts). */
  subject: string;
  state: DeliveryState;
  /** An open question whose sender is still waiting: unexpired, sender live, claim not released. */
  waitingOnYou: boolean;
}

/** Unread, open messages to `me` with seq > `after`, oldest first. */
export function hookMessages(ctx: HubContext, me: SessionId, after: MessageSeq): HookMessage[] {
  const db = ctx.db();
  const now = ctx.now();
  const rows = decodeRows(
    SeqMessageRow,
    db
      .prepare(
        `SELECT ${MESSAGE_WITH_SEQ_COLUMNS} FROM messages
         WHERE to_session = :me AND read_at IS NULL AND closed_at IS NULL AND rowid > :after ORDER BY rowid`,
      )
      .all({ me, after }),
    'messages',
  );
  if (rows.length === 0) return [];
  const senders = namesBySession(db, rows.map((r) => r.from_session));
  const released = releasedClaims(ctx, rows, now);
  return rows.map((r) => {
    const sender = senders.get(r.from_session);
    const senderGone =
      !sender || sender.ended_at !== null || now - sender.heartbeat_at > STALE_AFTER_MS || !ctx.isPidAlive(sender.pid);
    const { state } = deliveryState({
      kind: r.kind,
      closedReason: r.closed_reason,
      waitUntil: r.wait_until,
      now,
      senderEnded: senderGone,
      aboutClaimReleased: r.about_claim_id ? released.has(r.about_claim_id) : null,
      commitsSince: null,
      targetPath: null,
    });
    return {
      seq: r.seq,
      id: r.id,
      from: sender?.name ?? null,
      kind: r.kind,
      subject: messageSubject(r.body),
      state,
      waitingOnYou: r.kind === 'question' && state === 'live',
    };
  });
}
