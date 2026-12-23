/**
 * H3 — turn-end (Stop): an agent about to end its turn while another agent's
 * question waits on it is held once, with the questions listed, so the asker
 * isn't left waiting on an agent that went idle.
 *
 * Once per question set: only questions past `stop_held_upto` hold, and the
 * guarded advance of that cursor decides which of any racing hook processes
 * holds. The same questions never hold again on later turns (H2 and hub_inbox
 * still show them). `stop_hook_active` (Claude Code is already continuing
 * because of a Stop hook) always allows, so a hold can never loop.
 *
 * Only questions still waiting on you hold: open, unread, unexpired, sender
 * live, claim not released. Notices, expired questions and questions from a
 * gone sender never do.
 *
 * A hold also records the held turn (`stop_held_turn`, the payload's
 * `prompt_id`) in the same transaction, so the doorbell started by this same
 * Stop knows the agent isn't going idle (`agents/waiter.ts`).
 */
import { commitHold, holdText, planHold } from '../../shared/hold';
import { blockStop, type HookOutput } from '../output';
import type { StopPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export function stop(call: ClaudeHookCall<StopPayload>): HookOutput | null {
  const { payload, ctx, session } = call;
  if (payload.stop_hook_active === true) return null;
  if (payload.agent_id !== undefined) return null;
  if (!ctx || !session) return null;
  const me = session.agent.session_id;
  const plan = planHold(ctx, me);
  if (!plan || !commitHold(ctx, me, plan, payload.prompt_id)) return null;
  return blockStop(holdText(plan.questions));
}
