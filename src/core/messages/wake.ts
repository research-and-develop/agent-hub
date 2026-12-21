/**
 * The doorbell: `hub wait --agent <name>` blocks until a question that
 * deserves to WAKE that agent arrives, prints it, and exits — and the agent
 * harness turns the exit into a new turn.
 *
 * What wakes (everything else waits for the agent's next turn):
 *   - questions only (a notice is an FYI, not worth a whole turn)
 *   - open, unread, not expired, never woken for before
 *   - from a sender that is still live (nobody waits on a gone sender)
 *   - under the per-sender hourly budget, so two agents can't keep waking
 *     each other in a loop
 */
import type { DatabaseSync } from 'node:sqlite';

import { sweepDeadSessions } from '../agents/liveness';
import { findLiveByName, getAgent } from '../agents/queries';
import type { HubContext } from '../context';
import { pollUntil } from '../db/poll';
import { MessageRow, decodeRows, type AgentRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { HubError } from '../errors';
import type { AgentName, EpochMs, SessionId } from '../schemas';
import { buildViews, type MessageView } from './views';

export const WAKES_PER_SENDER_PER_HOUR = 6;
const HOUR_MS = 3_600_000;

export function pendingWakes(db: DatabaseSync, me: SessionId, now: EpochMs): MessageRow[] {
  const rows = db
    .prepare(
      `SELECT m.* FROM messages m JOIN agents s ON s.session_id = m.from_session
       WHERE m.to_session = :me AND m.kind = 'question' AND m.closed_at IS NULL AND m.read_at IS NULL
         AND m.notified_at IS NULL AND (m.wait_until IS NULL OR m.wait_until > :now) AND s.ended_at IS NULL
         AND (SELECT count(*) FROM messages n
              WHERE n.from_session = m.from_session AND n.to_session = :me AND n.notified_at > :since) < :limit
       ORDER BY m.created_at`,
    )
    .all({ me, now, since: now - HOUR_MS, limit: WAKES_PER_SENDER_PER_HOUR });
  return decodeRows(MessageRow, rows, 'messages');
}

/**
 * Mark `rows` as woken for, in one transaction, and return only the rows
 * whose mark this call made. Two waiters that both read the same pending
 * question race here; exactly one gets it back, the other keeps waiting.
 */
export function claimWakes(db: DatabaseSync, rows: MessageRow[], now: EpochMs): MessageRow[] {
  if (rows.length === 0) return [];
  return withImmediateTx(db, () => {
    const mark = db.prepare('UPDATE messages SET notified_at = ? WHERE id = ? AND notified_at IS NULL');
    return rows.filter((m) => Number(mark.run(now, m.id).changes) === 1);
  });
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
 * The waiter loop for one session: returns when a question that may wake it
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
  const agent = findLiveByName(ctx.db(), name);
  if (!agent) throw new HubError('NOT_FOUND', `No live agent is named "${name}" — register it before starting a waiter.`);
  return waitForSessionWake(ctx, agent.session_id, { ...opts, sweep: false, view: (rows, me) => buildViews(ctx, rows, me) });
}
