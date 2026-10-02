/**
 * Liveness: a session is dead when its heartbeat is stale OR its process is
 * gone. Neither alone is enough — Windows reuses pids (an alive pid may be
 * someone else), and a heartbeat lapses on laptop sleep (a stale heartbeat
 * may come back, which is why a live process revives its own session).
 *
 * Every process sweeps before it reads who is alive, so there is no
 * janitor daemon: whoever looks, cleans.
 */
import type { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import type { HubContext } from '../context';
import { decodeRows } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { EpochMs, Pid, SessionId } from '../schemas';

export const HEARTBEAT_INTERVAL_MS = 20_000;
export const STALE_AFTER_MS = 90_000;

/** End a session: stamp it and release every claim it still holds. */
export function endSession(db: DatabaseSync, id: SessionId, now: EpochMs): void {
  db.prepare('UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL').run({ id, now });
  db.prepare('UPDATE claims SET released_at = :now WHERE session_id = :id AND released_at IS NULL').run({ id, now });
}

const LiveProbe = z.object({ session_id: SessionId, pid: Pid, heartbeat_at: EpochMs });

/** Mark dead sessions ended. Returns the ids it ended. Never ends this process's own session. */
export function sweepDeadSessions(ctx: HubContext): SessionId[] {
  const db = ctx.db();
  const now = ctx.now();
  const live = decodeRows(LiveProbe, db.prepare('SELECT session_id, pid, heartbeat_at FROM agents WHERE ended_at IS NULL').all(), 'agents');
  const dead = live.filter(
    (a) => a.session_id !== ctx.session.id && (now - a.heartbeat_at > STALE_AFTER_MS || !ctx.isPidAlive(a.pid)),
  );
  if (dead.length === 0) return [];
  withImmediateTx(db, () => {
    for (const a of dead) endSession(db, a.session_id, now);
  });
  ctx.log.info('swept dead sessions', { count: dead.length });
  return dead.map((a) => a.session_id);
}
