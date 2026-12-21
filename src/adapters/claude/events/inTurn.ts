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
 *
 * First, it records the turn (`turn_id` ← the payload's `prompt_id`) when it
 * differs, at most about once per turn: a started turn retires the doorbell
 * (`agents/waiter.ts`). It does this before every early return except a
 * subagent's call (a subagent's `prompt_id` may not be the turn's), so the
 * first turn's `hub_register`, a hub tool, also records it.
 */
import { readTurnState, stampTurn } from '../../../core/agents/turn';
import type { HubContext } from '../../../core/context';
import { withImmediateTx } from '../../../core/db/tx';
import { plural } from '../../../core/format';
import { advanceCursor, readCursor } from '../../../core/messages/cursors';
import { hookMessages, type HookMessage } from '../../../core/messages/hookView';
import { MessageSeq, type DeliveryState, type PromptId, type SessionId } from '../../../core/schemas';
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

/** What a digest would show now (past `seen`, else the stored cursor); null when nothing is new. Reads only. */
export function planDigest(ctx: HubContext, session: SessionId, seen = readCursor(ctx.db(), session, 'nudged_upto')): DigestPlan | null {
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

/** Record the turn when it changed; a failure (busy DB) is left to the turn's next hook. */
function noteTurn(ctx: HubContext, session: SessionId, turn: PromptId | undefined, seen: PromptId | null): void {
  if (turn === undefined || turn === seen) return;
  try {
    stampTurn(ctx.db(), session, turn);
  } catch (e) {
    ctx.log.debug('could not record the turn; the next hook will', { error: e instanceof Error ? e.message : String(e) });
  }
}

export function inTurn(call: ClaudeHookCall<PostToolUsePayload | UserPromptSubmitPayload>): HookOutput | null {
  const { payload, ctx, session } = call;
  // Subagents don't own the session's inbox (nor its turn).
  if (payload.agent_id !== undefined) return null;
  if (!ctx || !session) return null;
  const me = session.agent.session_id;
  const state = readTurnState(ctx.db(), me);
  if (!state) return null;
  noteTurn(ctx, me, payload.prompt_id, state.turnId);
  // Our own tools' results already carry the unread nudge.
  if (payload.hook_event_name === 'PostToolUse' && isHubTool(payload.tool_name)) return null;
  const plan = planDigest(ctx, me, state.nudgedUpto);
  if (!plan || !commitDigest(ctx, me, plan)) return null;
  return addContext(payload.hook_event_name, digestText(plan.messages));
}
