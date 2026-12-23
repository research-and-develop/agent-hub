/**
 * inbox — a DIGEST, not a dump. One summary line, then one line per message
 * (subject = first line of the body), waiting questions first. Full text
 * comes only from read_messages, which is what marks a message read.
 *
 * Closed messages nobody has seen yet (withdrawn, superseded) are counted,
 * then marked read: they are delivered as "N closed while you were away"
 * and never shown again.
 *
 * What it lists counts as shown in this turn (`markShown`): often the subject
 * line is the whole answer, and waking the agent for it later would cost a
 * turn for nothing. A question still holds the turn end once. A subagent's
 * look doesn't count: its main agent hasn't seen the list.
 */
import { sweepDeadSessions } from '../agents/liveness';
import { borrowsSession, type HubContext } from '../context';
import { ago, plural } from '../format';
import type { SessionId } from '../schemas';
import { requireSession } from '../session';
import { inboxRows, markRead, openQuestionsFrom } from './queries';
import { markShown } from './cursors';
import { buildViews, type MessageView } from './views';
import { TOOL } from '../toolNames';

export interface InboxDigest {
  summary: string;
  messages: MessageView[];
  closedWhileAway: number;
  yourOpenQuestions: { id: string; to: string; subject: string; sent: string; state: string }[];
  hint: string;
}

/** Which inbox rows still deserve a line: unread, or a question still waiting on you. */
const showable = (v: MessageView) => v.state !== 'resolved' && (v.unread || v.waitingOnYou);

export function summarize(views: MessageView[]): string {
  if (views.length === 0) return 'No messages.';
  const waiting = views.filter((v) => v.waitingOnYou).length;
  const expired = views.filter((v) => v.state === 'expired').length;
  const notices = views.filter((v) => v.kind === 'notice').length;
  const parts = [
    waiting && `${waiting} waiting on you`,
    expired && `${expired} expired`,
    notices && plural(notices, 'notice'),
  ].filter(Boolean);
  return `${plural(views.length, 'message')}: ${parts.join(', ') || 'none need action'}.`;
}

export function readInbox(ctx: HubContext): InboxDigest {
  const me = requireSession(ctx);
  sweepDeadSessions(ctx);
  const db = ctx.db();
  const now = ctx.now();
  const rows = inboxRows(db, me.session_id);
  const views = buildViews(ctx, rows, me.session_id);

  const closedUnread = rows.filter((r) => r.closed_at !== null && r.read_at === null).map((r) => r.id);
  markRead(db, me.session_id, closedUnread, now);

  const messages = views.filter(showable).sort((a, b) => Number(b.waitingOnYou) - Number(a.waitingOnYou));
  if (!borrowsSession(ctx.session)) markShown(db, me.session_id, rows.map((r) => r.id));
  const mine = openQuestionsFrom(db, me.session_id);
  const mineViews = buildViews(ctx, mine, me.session_id);
  return {
    summary: summarize(messages),
    messages,
    closedWhileAway: closedUnread.length,
    yourOpenQuestions: mine.map((q, i) => ({
      id: q.id,
      to: mineViews[i]?.to ?? '(unknown)',
      subject: mineViews[i]?.subject ?? '',
      sent: ago(q.created_at, now),
      state: mineViews[i]?.state ?? 'live',
    })),
    hint: messages.length
      ? `Read full text with ${TOOL.readMessages}; answer questions with ${TOOL.reply} (against your code as it is NOW — say which commit).`
      : 'Nothing needs you.',
  };
}

/**
 * The one-line nudge appended to every tool result while something is
 * unread: the pull-level delivery that reaches an agent mid-turn anyway.
 * null when there is nothing to say (cheap: a single COUNT).
 */
export function unreadNudge(ctx: HubContext, me: SessionId): string | null {
  const row = ctx
    .db()
    .prepare(
      `SELECT count(*) AS n, sum(kind = 'question' AND (wait_until IS NULL OR wait_until > :now)) AS q
       FROM messages WHERE to_session = :me AND read_at IS NULL AND closed_at IS NULL`,
    )
    .get({ me, now: ctx.now() }) as { n: number; q: number | null } | undefined;
  const n = Number(row?.n ?? 0);
  if (n === 0) return null;
  const q = Number(row?.q ?? 0);
  return `agent-hub: ${plural(n, 'unread message')}${q ? ` (${plural(q, 'question')} waiting on you)` : ''} — call ${TOOL.inbox}.`;
}
