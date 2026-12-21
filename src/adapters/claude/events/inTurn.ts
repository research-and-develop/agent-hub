/**
 * H2 — the in-turn digest (PostToolUse, UserPromptSubmit): messages that
 * arrived since the last digest reach the agent during its turn, once.
 *
 * Read first, without a transaction: nothing new (the common case, on every
 * tool call) costs one cursor read and one query, and writes nothing. When
 * something is new, the guarded advance of `nudged_upto` decides which hook
 * process shows it; any other hook racing for the same messages shows
 * nothing. A digest lost to a crash after the advance is accepted: the MCP
 * unread nudge and hub_inbox still show the message.
 */
import type { HubContext } from '../../../core/context';
import { withImmediateTx } from '../../../core/db/tx';
import { plural } from '../../../core/format';
import { advanceCursor, readCursor } from '../../../core/messages/cursors';
import { hookMessages, type HookMessage } from '../../../core/messages/hookView';
import { MessageSeq, type DeliveryState, type SessionId } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { isHubTool } from '../mcpServer';
import { addContext, framedSubject, type HookOutput } from '../output';
import type { PostToolUsePayload, UserPromptSubmitPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export const DIGEST_LINES = 5;

export interface DigestPlan {
  seen: MessageSeq;
  messages: HookMessage[];
}

/** What a digest would show now; null when nothing is new. Reads only. */
export function planDigest(ctx: HubContext, session: SessionId): DigestPlan | null {
  const seen = readCursor(ctx.db(), session, 'nudged_upto');
  if (seen === null) return null;
  const messages = hookMessages(ctx, session, seen);
  return messages.length === 0 ? null : { seen, messages };
}

/** Claim the plan's messages for this hook: true for exactly one of any racing hooks. */
export function commitDigest(ctx: HubContext, session: SessionId, plan: DigestPlan): boolean {
  const last = plan.messages.at(-1);
  if (!last) return false;
  const db = ctx.db();
  return withImmediateTx(db, () => advanceCursor(db, session, 'nudged_upto', plan.seen, MessageSeq.parse(last.seq)));
}

const LABEL: Partial<Record<DeliveryState, string>> = {
  expired: ' [expired: the sender stopped waiting]',
  'sender-gone': ' [sender gone]',
  obsolete: ' [its claim was released]',
};

export function digestText(messages: HookMessage[]): string {
  const waiting = messages.filter((m) => m.waitingOnYou).length;
  const head = `agent-hub: ${plural(messages.length, 'new message')} for you${waiting ? ` (${plural(waiting, 'question')} waiting on you)` : ''}:`;
  const lines = messages.slice(0, DIGEST_LINES).map((m) => `- ${m.kind} ${framedSubject(m.subject, m.from)}${LABEL[m.state] ?? ''}`);
  if (messages.length > DIGEST_LINES) lines.push(`- +${messages.length - DIGEST_LINES} more`);
  return [head, ...lines, `Call ${TOOL.inbox} to see them; answer questions with ${TOOL.reply}.`].join('\n');
}

export function inTurn(call: ClaudeHookCall<PostToolUsePayload | UserPromptSubmitPayload>): HookOutput | null {
  const { payload, ctx, session } = call;
  // Subagents don't own the session's inbox; our own tools' results already carry the unread nudge.
  if (payload.agent_id !== undefined) return null;
  if (payload.hook_event_name === 'PostToolUse' && isHubTool(payload.tool_name)) return null;
  if (!ctx || !session) return null;
  const me = session.agent.session_id;
  const plan = planDigest(ctx, me);
  if (!plan || !commitDigest(ctx, me, plan)) return null;
  return addContext(payload.hook_event_name, digestText(plan.messages));
}
