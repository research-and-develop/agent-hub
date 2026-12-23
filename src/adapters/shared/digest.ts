/**
 * The in-turn digest: messages that arrived since the last one, shown once.
 *
 * Read first, without a transaction (`planDigest`); when something is new, the
 * guarded advance of `nudged_upto` (`commitDigest`) decides which hook call
 * shows it. The adapter decides when to ask and how the text is delivered.
 */
import { stampTurn } from '../../core/agents/turn';
import type { HubContext } from '../../core/context';
import { withImmediateTx } from '../../core/db/tx';
import { plural } from '../../core/format';
import { advanceCursor, readCursor } from '../../core/messages/cursors';
import { hookMessages, type HookMessage } from '../../core/messages/hookView';
import { MessageSeq, type DeliveryState, type PromptId, type SessionId } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { framedSubject } from './framing';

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
export function noteTurn(ctx: HubContext, session: SessionId, turn: PromptId | undefined, seen: PromptId | null): void {
  if (turn === undefined || turn === seen) return;
  try {
    stampTurn(ctx.db(), session, turn);
  } catch (e) {
    ctx.log.debug('could not record the turn; the next hook will', { error: e instanceof Error ? e.message : String(e) });
  }
}
