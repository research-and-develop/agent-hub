/** The in-turn digest (UserPromptSubmit, PostToolUse): messages that arrived since the last one, shown once (`shared/digest.ts`). */
import { commitDigest, digestText, planDigest } from '../../shared/digest';
import { isHubTool } from '../mcpServer';
import { addContext, type HookOutput } from '../output';
import type { PostToolUsePayload, UserPromptSubmitPayload } from '../payloads';
import type { CodexHookCall } from './index';

export function inTurn({ payload, hub, me, late }: CodexHookCall<UserPromptSubmitPayload | PostToolUsePayload>): HookOutput | null {
  if (!me) return null;
  // Our own tools' results already carry the unread nudge.
  if (payload.event === 'PostToolUse' && isHubTool(payload.tool_name)) return null;
  const plan = planDigest(hub, me.session_id);
  if (!plan || late() || !commitDigest(hub, me.session_id, plan)) return null;
  return addContext(payload.event, digestText(plan.messages));
}
