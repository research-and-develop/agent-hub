/**
 * Waking an idle agent. Two waiters use this: `hub wait [--agent <name>]`
 * (blocks until a message that deserves to WAKE that agent arrives, prints
 * it, and exits; the agent harness turns the exit into a new turn) and the
 * Claude Code doorbell (`src/adapters/claude/events/doorbell.ts`, an async
 * hook whose exit 2 wakes the session).
 *
 * What wakes (everything else waits for the agent's next turn):
 *   - a question: unexpired, from a sender that is still live (nobody waits
 *     on a gone sender)
 *   - an answer: any reply to a question this agent asked and didn't take
 *     back, even a late one or one whose sender has left since. The agent
 *     asked for it, and an idle agent has no other way to learn it came
 *   - never a plain notice: an FYI isn't worth a whole turn. So a "thanks"
 *     to an answer wakes nobody, and an exchange ends by itself
 *   - open, unread, never woken for before
 *   - under the per-sender hourly budget, so two agents can't keep waking
 *     each other in a loop
 */
import type { DatabaseSync } from 'node:sqlite';

import { findByAnyName } from '../agents/formerNames';
import { sweepDeadSessions } from '../agents/liveness';
import { getAgent } from '../agents/queries';
import type { HubContext } from '../context';
import { pollUntil } from '../db/poll';
import { SeqMessageRow, decodeRows, type AgentRow, type MessageRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { HubError } from '../errors';
import { plural } from '../format';
import type { AgentName, EpochMs, MessageKind, MessageSeq, SessionId } from '../schemas';
import { buildViews, type MessageView } from './views';

export const WAKES_PER_SENDER_PER_HOUR = 6;
const HOUR_MS = 3_600_000;

/**
 * The questions and answers that may wake `me` now, oldest first. `after` (a message
 * position) skips what the agent was already shown: the doorbell passes its
 * delivery cursors; `hub wait` passes nothing (0).
 */
export function pendingWakes(db: DatabaseSync, me: SessionId, now: EpochMs, after: MessageSeq | 0 = 0): SeqMessageRow[] {
  const rows = db
    .prepare(
      `SELECT m.rowid AS seq, m.* FROM messages m JOIN agents s ON s.session_id = m.from_session
       WHERE m.to_session = :me AND m.rowid > :after AND m.closed_at IS NULL AND m.read_at IS NULL AND m.notified_at IS NULL
         AND ((m.kind = 'question' AND (m.wait_until IS NULL OR m.wait_until > :now) AND s.ended_at IS NULL)
           OR (m.kind <> 'question' AND EXISTS (
                SELECT 1 FROM messages q
                WHERE q.id = m.reply_to AND q.from_session = :me AND q.kind = 'question' AND q.closed_reason = 'answered')))
         AND (SELECT count(*) FROM messages n
              WHERE n.from_session = m.from_session AND n.to_session = :me AND n.notified_at > :since) < :limit
       ORDER BY m.created_at`,
    )
    .all({ me, now, after, since: now - HOUR_MS, limit: WAKES_PER_SENDER_PER_HOUR });
  return decodeRows(SeqMessageRow, rows, 'messages');
}

/** "1 question and 2 answers", for a wake's text. What wakes is a question or an answer, never another notice. */
export function wakeCount(kinds: readonly MessageKind[]): string {
  const questions = kinds.filter((k) => k === 'question').length;
  const answers = kinds.length - questions;
  return [questions && plural(questions, 'question'), answers && plural(answers, 'answer')].filter(Boolean).join(' and ');
}

/**
 * Mark `rows` as woken for, in one transaction, and return only the rows
 * whose mark this call made. Two waiters that both read the same pending
 * message race here; exactly one gets it back, the other keeps waiting.
 */
export function claimWakes<R extends MessageRow>(db: DatabaseSync, rows: R[], now: EpochMs): R[] {
  if (rows.length === 0) return [];
  return withImmediateTx(db, () => markWakes(db, rows, now));
}

/** `claimWakes` without its transaction, for a caller already inside one. */
export function markWakes<R extends MessageRow>(db: DatabaseSync, rows: R[], now: EpochMs): R[] {
  const mark = db.prepare('UPDATE messages SET notified_at = ? WHERE id = ? AND notified_at IS NULL');
  return rows.filter((m) => Number(mark.run(now, m.id).changes) === 1);
}

export type WaitOutcome<V = MessageView> =
  | { status: 'woken'; agent: AgentRow; messages: V[] }
  | { status: 'ended'; agent: AgentRow }
  | { status: 'timeout'; agent: AgentRow };

export interface WaitOptions {
  timeoutMs: number;
  pollMs?: number;
  signal?: AbortSignal;
}

/**
 * The waiter loop for one session: returns when a message that may wake it
 * is claimed by THIS waiter, when the session ends, or at the timeout.
 * `sweep` runs the dead-session sweep once before waiting (a CLI waiter may;
 * a hook-run waiter must not). `view` renders the claimed rows.
 */
export async function waitForSessionWake<V>(
  ctx: HubContext,
  session: SessionId,
  opts: WaitOptions & { sweep: boolean; view: (rows: MessageRow[], me: SessionId) => V[] },
): Promise<WaitOutcome<V>> {
  const db = ctx.db();
  if (opts.sweep) sweepDeadSessions(ctx);
  const agent = getAgent(db, session);
  if (!agent || agent.ended_at !== null) throw new HubError('NOT_FOUND', 'That agent-hub session has ended; register again before starting a waiter.');

  const check = (): WaitOutcome<V> | null => {
    const current = getAgent(db, session);
    if (!current || current.ended_at !== null) return { status: 'ended', agent };
    const now = ctx.now();
    const mine = claimWakes(db, pendingWakes(db, session, now), now);
    return mine.length === 0 ? null : { status: 'woken', agent, messages: opts.view(mine, session) };
  };

  const outcome = await pollUntil(db, check, { timeoutMs: opts.timeoutMs, pollMs: opts.pollMs, signal: opts.signal });
  return outcome ?? { status: 'timeout', agent };
}

/** `hub wait --agent <name>`: sweep, find the live session by name, wait, render with full views. */
export async function waitForWake(ctx: HubContext, name: AgentName, opts: WaitOptions): Promise<WaitOutcome> {
  sweepDeadSessions(ctx);
  const agent = findByAnyName(ctx.db(), name)?.agent;
  if (!agent) throw new HubError('NOT_FOUND', `No live agent is named "${name}" — register it before starting a waiter.`);
  return waitForSessionWake(ctx, agent.session_id, { ...opts, sweep: false, view: (rows, me) => buildViews(ctx, rows, me) });
}
