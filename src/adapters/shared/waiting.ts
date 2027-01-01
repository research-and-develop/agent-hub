/**
 * Waiting for messages in an idle session's own server process, for a harness that
 * lets us start a turn: a **wait** holds the session's waiter slot and claims what
 * should wake it. How the turn is started, and whether that worked, is the adapter's.
 *
 * - All waits of a process have its pid, so the slot can't tell them apart: an ended
 *   one gives it up at once, before the next one's settle delay is over, and never
 *   touches it again.
 * - What wakes, and the claim that makes a message wake once, are those of Claude
 *   Code's doorbell (`core/messages/doorbellWake.ts`).
 * - A wake that failed is reported with `failed`. After MAX_FAILURES in a row the
 *   session is not woken any more.
 * - Nothing here throws or rejects into the server, or waits long for a lock.
 */
import { refreshDelivery } from '../../core/agents/delivery';
import { WAITER_REFRESH_MS, isCurrent, leaveWaiterSlot, readWaiterRow, refreshWaiterSlot, takeWaiterSlot, type WaiterTurn } from '../../core/agents/waiter';
import type { HubContext } from '../../core/context';
import { HOOK_BUSY_TIMEOUT_MS, withBusyTimeout } from '../../core/db/open';
import { pollUntil, realClock, type PollClock } from '../../core/db/poll';
import { commitDoorbellWake, planDoorbellWake, returnDoorbellWake, type DoorbellClaim, type WakeReceipt } from '../../core/messages/doorbellWake';
import { EpochMs, type DeliveryLevel, type MessageSeq, type SessionId } from '../../core/schemas';

export const MAX_FAILURES = 3;

export interface WaitingOptions {
  clock: PollClock;
  /** Before the first check: the turn may go on after all, and the next call then ends the wait. */
  settleMs: number;
  /** After a failed wake, before the next one. */
  retryMs: number;
}
export const WAITING_DEFAULTS: WaitingOptions = { clock: realClock, settleMs: 1_500, retryMs: 10_000 };

export interface WaitRequest {
  session: SessionId;
  turn: WaiterTurn;
  /** Ends the wait. */
  signal: AbortSignal;
  /** Wake only for messages later than this position. */
  floor?: MessageSeq | undefined;
}

/** Claimed: these messages wake nobody else. Report a wake that failed with its receipt. */
export type Woken = Extract<DoorbellClaim, { status: 'woken' }>;
/** Nothing to wait for any more. `elsewhere`: another process holds the session now. */
export interface Left {
  status: 'left';
  elsewhere: boolean;
}

export interface Wait {
  /** The next wake, or that there is none to come; after a failed wake, call it again. Never rejects. */
  next(): Promise<Woken | Left>;
  /** Call it when done with the wait, however that came. */
  leave(): void;
}

export interface Waiting {
  start(request: WaitRequest): Wait;
  /** A wake started its turn. */
  worked(): void;
  /** A wake started none: no wake before `retryMs`. `receipt`: its messages may wake again; null when it may have worked after all. */
  failed(session: SessionId, receipt: WakeReceipt | null): void;
  /** Wakes that failed in a row. */
  failures(): number;
  /** So many of them that there won't be another. */
  givenUp(): boolean;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const LEFT: Left = { status: 'left', elsewhere: false };
const ELSEWHERE: Left = { status: 'left', elsewhere: true };

/** One per server process, which serves one session. `capability`: what the harness's version can do. */
export function createWaiting(ctx: HubContext, capability: () => DeliveryLevel, options: Partial<WaitingOptions> = {}): Waiting {
  const opts = { ...WAITING_DEFAULTS, ...options };
  let failures = 0;
  /** No wake before this. */
  let retryAt = EpochMs.parse(0);

  /** A short piece of hub work that may fail (a busy hub): null then. */
  const attempt = <T>(what: string, work: () => T): T | null => {
    try {
      return withBusyTimeout(ctx.db(), HOOK_BUSY_TIMEOUT_MS, work);
    } catch (e) {
      ctx.log.debug(`waiting: could not ${what}`, { error: message(e) });
      return null;
    }
  };
  const showLevel = (session: SessionId) => attempt('refresh the delivery level', () => refreshDelivery(ctx, session, capability()));

  function start({ session, turn, signal, floor }: WaitRequest): Wait {
    /** It holds the slot, last refreshed at `lastBeat`. */
    let taken = false;
    let lastBeat = 0;
    let settled = false;

    /** One look at the hub: null to go on waiting. */
    function check(): Woken | Left | null {
      if (signal.aborted) return LEFT;
      const db = ctx.db();
      let row = readWaiterRow(db, session);
      if (!row) return LEFT;
      if (row.pid !== ctx.pid) return ELSEWHERE;
      if (!taken) {
        if (!takeWaiterSlot(db, session, ctx.pid, turn, ctx.now())) return LEFT;
        taken = true;
        lastBeat = ctx.now();
        refreshDelivery(ctx, session, capability());
        row = readWaiterRow(db, session);
      }
      if (row?.waiter_pid !== ctx.pid || !isCurrent(row, turn)) return LEFT;
      if (ctx.now() - lastBeat >= WAITER_REFRESH_MS) {
        refreshWaiterSlot(db, session, ctx.pid, ctx.now());
        lastBeat = ctx.now();
      }
      // Swept while the machine slept: the heartbeat brings the row back.
      if (row.ended_at !== null || ctx.now() < retryAt) return null;
      const plan = planDoorbellWake(ctx, row, floor);
      const claim = plan && commitDoorbellWake(ctx, session, ctx.pid, turn, plan);
      if (claim?.status !== 'woken') return claim?.status === 'leave' ? LEFT : null;
      taken = false; // the claim gave the slot up
      return claim;
    }

    const pause = (ms: number) => opts.clock.sleep(ms, signal).catch(() => undefined); // cut short when it ends

    return {
      async next() {
        if (!settled) await pause(opts.settleMs);
        settled = true;
        while (!signal.aborted) {
          try {
            const found = await pollUntil(ctx.db(), () => attempt('look for messages', check), { timeoutMs: Infinity, clock: opts.clock, signal });
            if (found?.status === 'woken') showLevel(session);
            return found ?? LEFT;
          } catch (e) {
            ctx.log.debug('waiting: the hub can’t be read; looking again', { error: message(e) });
            await pause(opts.retryMs);
          }
        }
        return LEFT;
      },
      leave() {
        if (taken) attempt('leave the slot', () => leaveWaiterSlot(ctx.db(), session, ctx.pid));
        taken = false;
        showLevel(session);
      },
    };
  }

  return {
    start,
    worked: () => void (failures = 0),
    failed(session, receipt) {
      failures++;
      retryAt = EpochMs.parse(ctx.now() + opts.retryMs);
      if (receipt) attempt('give a failed wake back', () => returnDoorbellWake(ctx, session, receipt));
    },
    failures: () => failures,
    givenUp: () => failures >= MAX_FAILURES,
  };
}
