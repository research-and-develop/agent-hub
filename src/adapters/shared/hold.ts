/**
 * The turn-end hold: the questions still waiting on an agent that is about to
 * stop, once per question set. The guarded advance of `stop_held_upto`
 * (`commitHold`) decides which of any racing hook calls holds.
 */
import { markStopHeld } from '../../core/agents/turn';
import type { HubContext } from '../../core/context';
import { withImmediateTx } from '../../core/db/tx';
import { plural } from '../../core/format';
import { advanceCursor, readCursor } from '../../core/messages/cursors';
import { hookMessages, type HookMessage } from '../../core/messages/hookView';
import type { MessageSeq, PromptId, SessionId } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { framedSubject } from './framing';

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
