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

export type WaitOutcome =
  | { status: 'woken'; agent: AgentRow; messages: MessageView[] }
  | { status: 'ended'; agent: AgentRow }
  | { status: 'timeout'; agent: AgentRow };

export async function waitForWake(
  ctx: HubContext,
  name: AgentName,
  opts: { timeoutMs: number; pollMs?: number; signal?: AbortSignal },
): Promise<WaitOutcome> {
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const agent = findLiveByName(db, name);
  if (!agent) throw new HubError('NOT_FOUND', `No live agent is named "${name}" — register it before starting a waiter.`);

  const check = (): WaitOutcome | null => {
    const current = getAgent(db, agent.session_id);
    if (!current || current.ended_at !== null) return { status: 'ended', agent };
    const now = ctx.now();
    const wakes = pendingWakes(db, agent.session_id, now);
    if (wakes.length === 0) return null;
    withImmediateTx(db, () => {
      const mark = db.prepare('UPDATE messages SET notified_at = ? WHERE id = ? AND notified_at IS NULL');
      for (const m of wakes) mark.run(now, m.id);
    });
    return { status: 'woken', agent, messages: buildViews(ctx, wakes, agent.session_id) };
  };

  const outcome = await pollUntil(db, check, { timeoutMs: opts.timeoutMs, pollMs: opts.pollMs, signal: opts.signal });
  return outcome ?? { status: 'timeout', agent };
}
