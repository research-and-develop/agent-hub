/**
 * send / reply / withdraw.
 *
 * - A message is addressed by NAME and bound to that name's live session. A
 *   name a session had before still leads to it (`agents/formerNames.ts`).
 * - It records the sender's HEAD and the claim it was about (preferring the
 *   recipient's, then the sender's), so delivery can tell what went stale.
 * - Newer replaces older: a new message from the same sender to the same
 *   recipient about the same target supersedes the older UNREAD ones, so an
 *   idle agent never works through a pile of outdated questions.
 * - Replying to a question closes it as "answered".
 * - Any live agent on the machine can be addressed. A path `about` needs
 *   both sides in the same project (paths are relative to a worktree); a
 *   resource `about` (a port, a database) works across projects.
 */
import { findByAnyName } from '../agents/formerNames';
import { sweepDeadSessions } from '../agents/liveness';
import { getAgent, listLiveAgents } from '../agents/queries';
import { targetsOverlap } from '../claims/overlap';
import { activeClaims } from '../claims/queries';
import type { HubContext } from '../context';
import { projectDisplayName, sameProject } from '../project';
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
import { TOOL } from '../toolNames';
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

/** When the recipient gets it. `wakes`: this message is a question or an answer, which may wake an idle agent. */
function deliveryNote(me: AgentRow, to: AgentRow, wakes: boolean): string {
  const where = sameProject(me.project, to.project) || (me.project === null && to.project === null) ? '' : ` (in ${to.project === null ? 'no repo' : projectDisplayName(to.project)})`;
  const who = `${to.name}${where}`;
  if (to.ended_at !== null) return `${who}'s session has ended; the message is stored but nobody may read it.`;
  if (to.delivery === 'idle-wake') return wakes ? `${who} is woken for it if idle.` : `${who} sees it in its next turn: a notice doesn't wake an idle agent.`;
  if (to.delivery === 'pull') return `${who} can't be woken: it sees this the next time it checks its inbox.`;
  return `${who} gets it during its current turn. If it is idle it can't be woken now, and sees this when its next turn starts.`;
}

/** Names shown when a recipient isn't found. */
export const UNKNOWN_NAME_LIST_MAX = 10;

function unknownName(me: AgentRow, name: string, live: AgentRow[]): HubError {
  const others = live.filter((a) => a.session_id !== me.session_id);
  const ordered = [...others.filter((a) => sameProject(a.project, me.project)), ...others.filter((a) => !sameProject(a.project, me.project))];
  const shown = ordered.slice(0, UNKNOWN_NAME_LIST_MAX).map((a) => a.name);
  const more = ordered.length - shown.length;
  const list = shown.length === 0 ? 'none besides you' : `${shown.join(', ')}${more > 0 ? ` +${more} more (${TOOL.listAgents})` : ''}`;
  return new HubError('NOT_FOUND', `No live agent is named "${name}". Live agents: ${list}.`);
}

/** A path is relative to a worktree, so a path `about` only means something inside one project. */
function aboutAllowed(me: AgentRow, to: AgentRow, about: ClaimTarget | undefined): boolean {
  return about === undefined || about.kind === 'resource' || sameProject(me.project, to.project);
}

/** Insert one message from `me`. Must run inside withImmediateTx. */
function insertMessage(ctx: HubContext, me: AgentRow, d: Draft): { id: MessageId; threadId: ThreadId; superseded: number } {
  const db = ctx.db();
  const now = ctx.now();
  const aboutKey = d.about ? targetKey(d.about) : null;
  // A path `about` is same-project by now (aboutAllowed); a resource matches machine-wide.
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
  const found = findByAnyName(db, input.to);
  if (!found) throw unknownName(me, input.to, listLiveAgents(db));
  const to = found.agent;
  if (to.session_id === me.session_id) throw new HubError('INVALID_INPUT', 'You cannot send a message to yourself.');
  if (!aboutAllowed(me, to, input.about)) {
    throw new HubError(
      'INVALID_INPUT',
      `"about" names a path, and ${to.name} works in ${to.project === null ? 'no repo' : projectDisplayName(to.project)}, not your project: paths only mean something inside one repo. Drop "about", put the path in the body, or use a resource target (res:…).`,
    );
  }
  // Staleness compares the sender's HEAD with the recipient's repo: only worth it within one project.
  const head = sameProject(me.project, to.project) ? (ctx.git.context()?.head ?? null) : null;
  const sent = withImmediateTx(db, () => insertMessage(ctx, me, { ...input, to, head }));
  const delivery = `${found.former ? `${input.to} is called ${to.name} now. ` : ''}${deliveryNote(me, to, input.kind === 'question')}`;
  return { messageId: sent.id, threadId: sent.threadId, to: to.name, kind: input.kind, superseded: sent.superseded, delivery };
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
  const before = getAgent(db, otherId);
  const kind = input.kind ?? 'notice';
  const now = ctx.now();
  const head = before && sameProject(me.project, before.project) ? (ctx.git.context()?.head ?? null) : null;
  const gone = () => new HubError('NOT_FOUND', `No message ${input.to} addressed to or sent by you.`);

  return withImmediateTx(db, () => {
    // Re-read inside the lock: retention may have removed the thread since the check above.
    const current = getMessage(db, original.id);
    const other = current ? getAgent(db, otherId) : null;
    if (!current || !other) throw gone();
    const about = current.about_key ?? undefined;
    const sent = insertMessage(ctx, me, {
      to: other,
      kind,
      body: input.body,
      wait: input.wait,
      about: aboutAllowed(me, other, about) ? about : undefined,
      replyTo: current,
      head,
    });
    const answeringQuestion = current.to_session === me.session_id && current.kind === 'question' && current.closed_at === null;
    if (answeringQuestion) {
      db.prepare("UPDATE messages SET closed_at = :now, closed_reason = 'answered', read_at = coalesce(read_at, :now) WHERE id = :id").run({ now, id: current.id });
    }
    // The same rule as `pendingWakes`: any reply to a question they asked and didn't take back.
    const isAnswer = current.to_session === me.session_id && current.kind === 'question' && (answeringQuestion || current.closed_reason === 'answered');
    const delivery = deliveryNote(me, other, kind === 'question' || isAnswer);
    return { messageId: sent.id, threadId: sent.threadId, to: other.name, kind, superseded: 0, delivery, closedQuestion: answeringQuestion };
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
