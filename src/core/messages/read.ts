import type { HubContext } from '../context';
import { HubError } from '../errors';
import type { ReadMessagesInput } from '../schemas';
import { requireSession } from '../session';
import { inboxRows, markRead, messagesForParty } from './queries';
import { buildFullViews, type FullMessageView } from './views';

/**
 * Full text of messages, marking the ones addressed to you as read. With no
 * ids: every open unread message to you. Ids you are not a party to are
 * NOT_FOUND — the error never says whether such a message exists.
 */
export function readMessages(ctx: HubContext, input: ReadMessagesInput): { messages: FullMessageView[] } {
  const me = requireSession(ctx);
  const db = ctx.db();
  const rows = input.messageIds
    ? messagesForParty(db, me.session_id, input.messageIds)
    : inboxRows(db, me.session_id).filter((r) => r.read_at === null && r.closed_at === null);
  if (input.messageIds) {
    const found = new Set<string>(rows.map((r) => r.id));
    const missing = input.messageIds.filter((id) => !found.has(id));
    if (missing.length) throw new HubError('NOT_FOUND', `No message addressed to or sent by you: ${missing.join(', ')}.`);
  }
  const messages = buildFullViews(ctx, rows, me.session_id);
  markRead(db, me.session_id, rows.map((r) => r.id), ctx.now());
  return { messages };
}
