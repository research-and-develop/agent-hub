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
import { readTurnState } from '../../../core/agents/turn';
import { commitDigest, digestText, noteTurn, planDigest } from '../../shared/digest';
import { isHubTool } from '../mcpServer';
import { addContext, type HookOutput } from '../output';
import type { PostToolUsePayload, UserPromptSubmitPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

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
