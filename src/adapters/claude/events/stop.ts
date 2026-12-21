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
import { markStopHeld } from '../../../core/agents/turn';
import type { HubContext } from '../../../core/context';
import { withImmediateTx } from '../../../core/db/tx';
import { plural } from '../../../core/format';
import { advanceCursor, readCursor } from '../../../core/messages/cursors';
import { hookMessages, type HookMessage } from '../../../core/messages/hookView';
import type { MessageSeq, PromptId, SessionId } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import { blockStop, framedSubject, type HookOutput } from '../output';
import type { StopPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

export const HOLD_LINES = 5;

export interface HoldPlan {
  seen: MessageSeq;
  questions: HookMessage[];
}

/** The questions a Stop would be held for now; null when none. Reads only. */
export function planHold(ctx: HubContext, session: SessionId): HoldPlan | null {
  const seen = readCursor(ctx.db(), session, 'stop_held_upto');
  if (seen === null) return null;
  const questions = hookMessages(ctx, session, seen).filter((m) => m.waitingOnYou);
  return questions.length === 0 ? null : { seen, questions };
}

/** Claim the plan's questions for this hook: true for exactly one of any racing hooks. Records the held turn. */
export function commitHold(ctx: HubContext, session: SessionId, plan: HoldPlan, turn?: PromptId): boolean {
  const last = plan.questions.at(-1);
  if (!last) return false;
  const db = ctx.db();
  return withImmediateTx(db, () => {
    const held = advanceCursor(db, session, 'stop_held_upto', plan.seen, last.seq);
    if (held && turn !== undefined) markStopHeld(db, session, turn);
    return held;
  });
}

export function holdText(questions: HookMessage[]): string {
  const head = `agent-hub: before you stop, ${plural(questions.length, 'question')} from other agents ${questions.length === 1 ? 'is' : 'are'} waiting on you:`;
  const lines = questions.slice(0, HOLD_LINES).map((q) => `- ${framedSubject(q.subject, q.from)} (id ${q.id})`);
  if (questions.length > HOLD_LINES) lines.push(`- +${questions.length - HOLD_LINES} more (${TOOL.inbox} lists them)`);
  return [
    head,
    ...lines,
    `Answer each with ${TOOL.reply} (to: its id), or reply that you can't, before stopping. You won't be held again for these.`,
  ].join('\n');
}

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
