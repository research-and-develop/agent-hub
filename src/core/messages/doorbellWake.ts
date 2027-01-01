/**
 * What a doorbell (an idle agent's waiter in the slot, `agents/waiter.ts`)
 * wakes for, and the claim that makes the wake its own.
 *
 * Plan first, unlocked (an idle doorbell checks on every hub commit, so it
 * must not take the write lock to find nothing): messages past BOTH
 * delivery cursors (never shown in-turn, never held at a turn end) that may
 * wake (`pendingWakes`: questions, and answers to the agent's own). A
 * question must also still wait on the agent by the hooks' rule
 * (`hookMessages`: sender live, claim not released, unexpired).
 *
 * Commit in one IMMEDIATE transaction that re-validates everything the plan
 * read: the slot is still this doorbell's, it is still current, the session
 * isn't ended, and each planned message still may wake past the cursors as
 * they are NOW (a digest or a hold since the plan drops it). Then mark
 * `notified_at` (exactly once per message, shared with `hub wait`),
 * advance `stop_held_upto` to the last claimed message (so a turn-end hold
 * racing this claim doesn't hold the same questions again) and leave the
 * slot. Cursors for the in-turn
 * digest are NOT advanced: a wake lost after its claim still reaches the
 * agent in its next turn and in hub_inbox.
 */
import type { HubContext } from '../context';
import { advanceCursor } from './cursors';
import { withImmediateTx } from '../db/tx';
import type { SeqMessageRow } from '../db/rows';
import { MessageSeq, type EpochMs, type MessageId, type Pid, type SessionId } from '../schemas';
import { isCurrent, leaveWaiterSlot, readWaiterRow, type WaiterRow, type WaiterTurn } from '../agents/waiter';
import { hookMessages, type HookMessage } from './hookView';
import { markWakes, pendingWakes } from './wake';

export interface DoorbellPlan {
  rows: SeqMessageRow[];
  /** The same messages as the hooks show them (sender names), for the wake text. */
  messages: HookMessage[];
}

const afterOf = (row: Pick<WaiterRow, 'nudged_upto' | 'stop_held_upto'>): MessageSeq =>
  MessageSeq.parse(Math.max(row.nudged_upto, row.stop_held_upto));

/** The messages this doorbell would wake for now, from a row it just read; null when none. `floor`: only ones later than that position. Reads only. */
export function planDoorbellWake(ctx: HubContext, row: WaiterRow, floor?: MessageSeq): DoorbellPlan | null {
  const after = MessageSeq.parse(Math.max(afterOf(row), floor ?? 0));
  // A notice stays a candidate here: only `pendingWakes` knows whether it answers a question of this agent.
  const waiting = hookMessages(ctx, row.session_id, after).filter((m) => m.waitingOnYou || m.kind !== 'question');
  if (waiting.length === 0) return null;
  const ids = new Set(waiting.map((m) => m.id));
  const rows = pendingWakes(ctx.db(), row.session_id, ctx.now(), after).filter((r) => ids.has(r.id));
  if (rows.length === 0) return null;
  const kept = new Set(rows.map((r) => r.id));
  return { rows, messages: waiting.filter((m) => kept.has(m.id)) };
}

/** What a claim wrote, for giving it back. */
export interface WakeReceipt {
  ids: MessageId[];
  at: EpochMs;
  /** `stop_held_upto` before and after. */
  heldFrom: MessageSeq;
  heldTo: MessageSeq;
}

export type DoorbellClaim =
  | { status: 'woken'; messages: HookMessage[]; receipt: WakeReceipt }
  /** The slot isn't this doorbell's any more, it is outdated, or the session is gone: stop waiting. */
  | { status: 'leave' }
  /** Something changed since the plan (a digest, a hold, an answer, another waiter's claim, a sweep): plan again later. */
  | { status: 'retry' };

export function commitDoorbellWake(ctx: HubContext, session: SessionId, me: Pid, turn: WaiterTurn, plan: DoorbellPlan): DoorbellClaim {
  const db = ctx.db();
  return withImmediateTx(db, (): DoorbellClaim => {
    const row = readWaiterRow(db, session);
    if (!row || row.waiter_pid !== me || !isCurrent(row, turn)) return { status: 'leave' };
    if (row.ended_at !== null) return { status: 'retry' };
    const still = new Set(pendingWakes(db, session, ctx.now(), afterOf(row)).map((r) => r.id));
    const at = ctx.now();
    const marked = markWakes(db, plan.rows.filter((r) => still.has(r.id)), at);
    const last = marked.at(-1);
    if (!last) return { status: 'retry' }; // nothing was written
    advanceCursor(db, session, 'stop_held_upto', row.stop_held_upto, last.seq);
    leaveWaiterSlot(db, session, me);
    const ids = new Set(marked.map((r) => r.id));
    const receipt = { ids: [...ids], at, heldFrom: row.stop_held_upto, heldTo: last.seq };
    return { status: 'woken', messages: plan.messages.filter((m) => ids.has(m.id)), receipt };
  });
}

/**
 * Undo a claim whose wake certainly never reached the agent, so its messages can
 * wake again. A turn-end hold that moved the cursor since keeps its place.
 */
export function returnDoorbellWake(ctx: HubContext, session: SessionId, { ids, at, heldFrom, heldTo }: WakeReceipt): void {
  const db = ctx.db();
  withImmediateTx(db, () => {
    const unmark = db.prepare('UPDATE messages SET notified_at = NULL WHERE id = ? AND notified_at = ?');
    for (const id of ids) unmark.run(id, at);
    db.prepare('UPDATE agents SET stop_held_upto = :heldFrom WHERE session_id = :session AND stop_held_upto = :heldTo').run({ session, heldFrom, heldTo });
  });
}
