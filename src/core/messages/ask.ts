/**
 * ask = send a question, then block briefly for the reply.
 *
 * The block is short (default 30s, max 2m) on purpose: an MCP tool call that
 * hangs for the question's whole wait would hit client timeouts and freeze
 * the asking agent. If no reply arrives in time, the result says so and the
 * reply lands in the inbox later like any other message.
 */
import type { HubContext } from '../context';
import { MessageRow, decodeRow } from '../db/rows';
import { pollUntil } from '../db/poll';
import { DEFAULT_ASK_BLOCK_MS, type AskInput } from '../schemas';
import { HubError } from '../errors';
import { markRead } from './queries';
import { sendMessage, type SendResult } from './send';
import { buildFullViews, type FullMessageView } from './views';

export type AskResult =
  | { status: 'answered'; question: SendResult; reply: FullMessageView }
  | { status: 'pending'; question: SendResult; note: string };

export async function askQuestion(ctx: HubContext, input: AskInput, opts: { pollMs?: number } = {}): Promise<AskResult> {
  const { block, ...rest } = input;
  const question = sendMessage(ctx, { ...rest, kind: 'question' });
  const db = ctx.db();
  const me = ctx.session.id;
  const findReply = () => {
    const row = db
      .prepare('SELECT * FROM messages WHERE reply_to = ? AND to_session = ? ORDER BY created_at LIMIT 1')
      .get(question.messageId, me);
    return row ? decodeRow(MessageRow, row, 'messages') : null;
  };
  const reply = await pollUntil(db, findReply, { timeoutMs: block ?? DEFAULT_ASK_BLOCK_MS, pollMs: opts.pollMs ?? 500 });
  if (!reply || !me) {
    return {
      status: 'pending',
      question,
      note: `No reply yet from ${question.to}. Keep working; the answer will show up in your inbox (message ${question.messageId}).`,
    };
  }
  markRead(db, me, [reply.id], ctx.now());
  const [view] = buildFullViews(ctx, [reply], me);
  if (!view) throw new HubError('INTERNAL', 'reply view missing');
  return { status: 'answered', question, reply: view };
}
