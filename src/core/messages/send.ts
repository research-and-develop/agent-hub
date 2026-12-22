/**
 * send / reply / withdraw.
 *
 * - A message is addressed by NAME and bound to that name's live session.
 * - It records the sender's HEAD and the claim it was about (preferring the
 *   recipient's, then the sender's), so delivery can tell what went stale.
 * - Newer replaces older: a new message from the same sender to the same
 *   recipient about the same target supersedes the older UNREAD ones, so an
 *   idle agent never works through a pile of outdated questions.
 * - Replying to a question closes it as "answered".
 */
import { sweepDeadSessions } from '../agents/liveness';
import { findLiveByName, getAgent, listLiveAgents } from '../agents/queries';
import { targetsOverlap } from '../claims/overlap';
import { activeClaims } from '../claims/queries';
import type { HubContext } from '../context';
import type { AgentRow, MessageRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { HubError } from '../errors';
import {
  DEFAULT_QUESTION_WAIT_MS,
  newMessageId,
  newThreadId,
  targetKey,
  type ClaimTarget,
  type GitSha,
  type MessageBody,
  type MessageId,
  type MessageKind,
  type MessageRefInput,
  type ReplyInput,
  type SendMessageInput,
  type ThreadId,
} from '../schemas';
import { requireSession } from '../session';
import { getMessage } from './queries';

interface Draft {
  to: AgentRow;
  kind: MessageKind;
  body: MessageBody;
  about?: ClaimTarget | undefined;
  wait?: number | undefined;
  replyTo?: MessageRow;
  /** Resolved BEFORE the transaction: never spawn git while holding the write lock. */
  head: GitSha | null;
}

export interface SendResult {
  messageId: MessageId;
  threadId: ThreadId;
  to: string;
  kind: MessageKind;
  superseded: number;
  delivery: string;
}

function deliveryNote(to: AgentRow): string {
  if (to.ended_at !== null) return `${to.name}'s session has ended; the message is stored but nobody may read it.`;
  if (to.delivery === 'idle-wake') return `${to.name} is woken for questions when idle.`;
  if (to.delivery === 'pull') return `${to.name} sees it the next time it checks its inbox.`;
  return `${to.name} gets it during its current turn (${to.delivery}).`;
}

/** Insert one message from `me`. Must run inside withImmediateTx. */
function insertMessage(ctx: HubContext, me: AgentRow, d: Draft): { id: MessageId; threadId: ThreadId; superseded: number } {
  const db = ctx.db();
  const now = ctx.now();
  const aboutKey = d.about ? targetKey(d.about) : null;
  // P2 adds the cross-project rule for `about`; until then the sender's project scopes it.
  const overlapping = d.about ? activeClaims(db, now, me.project).filter((c) => d.about && targetsOverlap(c.target_key, d.about)) : [];
  const aboutClaim =
    overlapping.find((c) => c.session_id === d.to.session_id) ?? overlapping.find((c) => c.session_id === me.session_id) ?? overlapping[0];

  let superseded = 0;
  if (aboutKey && !d.replyTo) {
    superseded = Number(
      db
        .prepare(
          `UPDATE messages SET closed_at = :now, closed_reason = 'superseded'
           WHERE from_session = :me AND to_session = :to AND about_key = :key AND closed_at IS NULL AND read_at IS NULL`,
        )
        .run({ now, me: me.session_id, to: d.to.session_id, key: aboutKey }).changes,
    );
  }

  const id = newMessageId();
  const threadId = d.replyTo?.thread_id ?? newThreadId();
  const wait = d.kind === 'question' ? (d.wait ?? DEFAULT_QUESTION_WAIT_MS) : null;
  db.prepare(
    `INSERT INTO messages (id, thread_id, from_session, to_session, kind, about_key, about_claim_id, body, sender_head, reply_to, created_at, wait_until)
     VALUES (:id, :thread, :from, :to, :kind, :about, :claim, :body, :head, :replyTo, :now, :waitUntil)`,
  ).run({
    id,
    thread: threadId,
    from: me.session_id,
    to: d.to.session_id,
    kind: d.kind,
    about: aboutKey,
    claim: aboutClaim?.id ?? null,
    body: d.body,
    head: d.head,
    replyTo: d.replyTo?.id ?? null,
    now,
    waitUntil: wait === null ? null : now + wait,
  });
  return { id, threadId, superseded };
}

export function sendMessage(ctx: HubContext, input: SendMessageInput): SendResult {
  const me = requireSession(ctx);
  sweepDeadSessions(ctx);
  const db = ctx.db();
  const to = findLiveByName(db, input.to);
  if (!to) {
    const live = listLiveAgents(db).filter((a) => a.session_id !== me.session_id).map((a) => a.name);
    throw new HubError('NOT_FOUND', `No live agent is named "${input.to}". Live agents: ${live.length ? live.join(', ') : 'none besides you'}.`);
  }
  if (to.session_id === me.session_id) throw new HubError('INVALID_INPUT', 'You cannot send a message to yourself.');
  const head = ctx.git.context()?.head ?? null;
  const sent = withImmediateTx(db, () => insertMessage(ctx, me, { ...input, to, head }));
  return { messageId: sent.id, threadId: sent.threadId, to: to.name, kind: input.kind, superseded: sent.superseded, delivery: deliveryNote(to) };
}

export function replyToMessage(ctx: HubContext, input: ReplyInput): SendResult & { closedQuestion: boolean } {
  const me = requireSession(ctx);
  const db = ctx.db();
  const original = getMessage(db, input.to);
  // Not a party → indistinguishable from not existing: never leak other agents' traffic.
  if (!original || (original.to_session !== me.session_id && original.from_session !== me.session_id)) {
    throw new HubError('NOT_FOUND', `No message ${input.to} addressed to or sent by you.`);
  }
  const otherId = original.from_session === me.session_id ? original.to_session : original.from_session;
  const other = getAgent(db, otherId);
  if (!other) throw new HubError('INTERNAL', 'message party has no agent row');
  const kind = input.kind ?? 'notice';
  const now = ctx.now();
  const head = ctx.git.context()?.head ?? null;

  return withImmediateTx(db, () => {
    const sent = insertMessage(ctx, me, {
      to: other,
      kind,
      body: input.body,
      wait: input.wait,
      about: original.about_key ?? undefined,
      replyTo: original,
      head,
    });
    const answeringQuestion = original.to_session === me.session_id && original.kind === 'question' && original.closed_at === null;
    if (answeringQuestion) {
      db.prepare("UPDATE messages SET closed_at = :now, closed_reason = 'answered', read_at = coalesce(read_at, :now) WHERE id = :id").run({ now, id: original.id });
    }
    return { messageId: sent.id, threadId: sent.threadId, to: other.name, kind, superseded: 0, delivery: deliveryNote(other), closedQuestion: answeringQuestion };
  });
}

/** The sender closes its own open question ("never mind, found it"). Idempotent. */
export function withdrawMessage(ctx: HubContext, input: MessageRefInput): { withdrawn: boolean } {
  const me = requireSession(ctx);
  const db = ctx.db();
  const msg = getMessage(db, input.messageId);
  if (!msg || msg.from_session !== me.session_id) throw new HubError('NOT_FOUND', `No message ${input.messageId} sent by you.`);
  const changed = db
    .prepare("UPDATE messages SET closed_at = :now, closed_reason = 'withdrawn' WHERE id = :id AND closed_at IS NULL")
    .run({ now: ctx.now(), id: msg.id }).changes;
  return { withdrawn: Number(changed) > 0 };
}
