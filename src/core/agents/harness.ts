/**
 * The link between a hub session and its harness process (Claude Code's pid),
 * so a hook, a short-lived child of that process with no session of its own,
 * can find the session it belongs to. Core stores and looks up
 * `(harness, harness_pid)`; the rule for finding the pid is the adapter's
 * (`src/adapters/<agent>/harnessPid.ts`).
 *
 * One live row per harness process (index `agents_live_harness_pid_uq`):
 * - the holder's MCP process is gone (a restart): it is ended first, which
 *   releases its claims (claims never carry over);
 * - the holder is alive (two hub servers in one harness): the newcomer goes
 *   without the link and retries on each heartbeat, so the two never end
 *   each other. The first server linked wins.
 */
import type { DatabaseSync } from 'node:sqlite';

import { z } from '../z';

import type { HubContext, SessionState } from '../context';
import { AgentRow, decodeRow, decodeRows } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { Pid, SessionId, type EpochMs, type HarnessKind } from '../schemas';
import { STALE_AFTER_MS, endSession, sweepDeadSessions } from './liveness';

/** How long an ended row still counts as its harness's session while its MCP process lives (laptop sleep). */
export const RECENTLY_ENDED_MS = 3 * 60_000;

export interface HarnessPidTake {
  /** The pid to write as `harness_pid`; null when there is none or another live server holds it. */
  pid: Pid | null;
  /** The live session holding the pid, when that is why `pid` is null. */
  heldBy: SessionId | null;
}

const Holder = z.object({ session_id: SessionId, pid: Pid });

/**
 * Inside the caller's write transaction: may session `mine` hold its harness
 * pid? Ends a holder whose MCP process is gone. Plain statements, no
 * transaction of its own.
 */
export function takeHarnessPid(ctx: HubContext, db: DatabaseSync, mine: SessionId | null, now: EpochMs): HarnessPidTake {
  const pid = ctx.session.harness?.pid ?? null;
  if (!ctx.session.harness || pid === null) return { pid: null, heldBy: null };
  const raw = db
    .prepare(
      `SELECT session_id, pid FROM agents
       WHERE harness = :kind AND harness_pid = :pid AND ended_at IS NULL AND session_id IS NOT :mine`,
    )
    .get({ kind: ctx.session.harness.kind, pid, mine });
  if (!raw) return { pid, heldBy: null };
  const holder = decodeRow(Holder, raw, 'agents');
  if (ctx.isPidAlive(holder.pid)) return { pid: null, heldBy: holder.session_id };
  endSession(db, holder.session_id, now);
  ctx.log.info('ended the session of a gone MCP server in this harness process', { ended: holder.session_id });
  return { pid, heldBy: null };
}

/** The session knows its harness pid but its row doesn't hold it yet. */
export const needsHarnessLink = (s: SessionState): boolean => s.id !== null && s.harness?.pid != null && !s.linked;

const isConstraintError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'errcode' in e && typeof e.errcode === 'number' && (e.errcode & 0xff) === 19;

/**
 * Write the session's harness, version and (when free) pid onto its live row.
 * For a session registered before the harness was known, and for the
 * heartbeat's retry while another server held the pid. Sweeps first, outside
 * the transaction. A constraint error (a writer outside these rules) is
 * logged and left for the next beat. Returns whether the row holds the pid.
 */
export function linkHarness(ctx: HubContext): boolean {
  const { id, harness } = ctx.session;
  if (!id || !harness) return false;
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  try {
    ctx.session.linked = withImmediateTx(db, () => {
      const take = takeHarnessPid(ctx, db, id, now);
      const changed = db
        .prepare(
          `UPDATE agents SET harness = :kind, harness_pid = :pid, harness_version = coalesce(:version, harness_version)
           WHERE session_id = :id AND ended_at IS NULL`,
        )
        .run({ id, kind: harness.kind, pid: take.pid, version: harness.version }).changes;
      return Number(changed) > 0 && take.pid !== null;
    });
  } catch (e) {
    if (!isConstraintError(e)) throw e;
    ctx.log.debug('harness link hit a constraint; retrying on the next heartbeat', { error: String(e) });
    ctx.session.linked = false;
  }
  return ctx.session.linked;
}

export interface HarnessSession {
  agent: AgentRow;
  /** `live` by the sweep's rule; `sleeping`: stale or recently ended while its MCP process still lives. */
  state: 'live' | 'sleeping';
}

/**
 * The session a harness process belongs to, for hooks. Read-only: it never
 * sweeps, revives or ends anything. A row whose MCP process is gone (crash,
 * exit) doesn't count, so the caller is unregistered.
 */
export function findSessionByHarness(ctx: HubContext, harness: HarnessKind, pid: Pid): HarnessSession | null {
  const now = ctx.now();
  const rows = decodeRows(
    AgentRow,
    ctx
      .db()
      .prepare(
        `SELECT * FROM agents
         WHERE harness = :harness AND harness_pid = :pid AND (ended_at IS NULL OR ended_at > :since)
         ORDER BY ended_at IS NOT NULL, coalesce(ended_at, heartbeat_at) DESC`,
      )
      .all({ harness, pid, since: now - RECENTLY_ENDED_MS }),
    'agents',
  );
  for (const agent of rows) {
    if (!ctx.isPidAlive(agent.pid)) continue;
    const fresh = agent.ended_at === null && now - agent.heartbeat_at <= STALE_AFTER_MS;
    return { agent, state: fresh ? 'live' : 'sleeping' };
  }
  return null;
}
