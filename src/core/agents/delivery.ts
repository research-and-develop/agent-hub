/**
 * A session's delivery level, a pure function of what actually runs:
 *
 *   min(capability, hooks ran ? (waiter live ? idle-wake : turn-end) : pull)
 *
 * - capability: the adapter's level for the harness version, passed in (core
 *   can't import adapters).
 * - hooks ran: `hook_seen_at` is set. It stays set if hooks are uninstalled
 *   mid-session, so the level stays raised (accepted).
 * - waiter live: `waiter_pid` alive and `waiter_seen_at` under 2 minutes old,
 *   so a reused pid alone can't fake it.
 *
 * Every writer (hooks, waiters) goes through `refreshDelivery`, which
 * re-reads the inputs and writes inside one IMMEDIATE transaction, so a stale
 * computation can never lower what another process raised.
 */
import { z } from 'zod';

import type { HubContext } from '../context';
import { decodeRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { DeliveryLevel, EpochMs, Pid, minDelivery, type SessionId } from '../schemas';

export const WAITER_FRESH_MS = 2 * 60_000;

export interface DeliveryFacts {
  capability: DeliveryLevel;
  hooksRan: boolean;
  waiterLive: boolean;
}

export function deliveryLevel(f: DeliveryFacts): DeliveryLevel {
  const running: DeliveryLevel = !f.hooksRan ? 'pull' : f.waiterLive ? 'idle-wake' : 'turn-end';
  return minDelivery(f.capability, running);
}

const Inputs = z.object({
  delivery: DeliveryLevel,
  hook_seen_at: EpochMs.nullable(),
  waiter_pid: Pid.nullable(),
  waiter_seen_at: EpochMs.nullable(),
});

function computed(ctx: HubContext, session: SessionId, capability: DeliveryLevel) {
  const raw = ctx
    .db()
    .prepare('SELECT delivery, hook_seen_at, waiter_pid, waiter_seen_at FROM agents WHERE session_id = ?')
    .get(session);
  if (!raw) return null;
  const row = decodeRow(Inputs, raw, 'agents');
  const waiterLive =
    row.waiter_pid !== null &&
    row.waiter_seen_at !== null &&
    ctx.now() - row.waiter_seen_at < WAITER_FRESH_MS &&
    ctx.isPidAlive(row.waiter_pid);
  return { stored: row.delivery, level: deliveryLevel({ capability, hooksRan: row.hook_seen_at !== null, waiterLive }) };
}

/**
 * Recompute and store the session's level; returns it, or null for an unknown
 * session. An unlocked read first: when the stored level already matches,
 * nothing is locked or written. Opens its own transaction: never call it
 * inside `withImmediateTx`.
 */
export function refreshDelivery(ctx: HubContext, session: SessionId, capability: DeliveryLevel): DeliveryLevel | null {
  const first = computed(ctx, session, capability);
  if (!first || first.level === first.stored) return first?.level ?? null;
  const db = ctx.db();
  return withImmediateTx(db, () => {
    const now = computed(ctx, session, capability);
    if (now && now.level !== now.stored) {
      db.prepare('UPDATE agents SET delivery = :level WHERE session_id = :session').run({ level: now.level, session });
    }
    return now?.level ?? null;
  });
}
