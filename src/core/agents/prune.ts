/**
 * Retention: delete what is over, so ended sessions don't pile up in the
 * machine-wide file. Called only from the MCP server's heartbeat timer
 * (guard: no-prune-outside-runtime.test.ts), never from a tool call, a hook
 * or the CLI.
 *
 * Throttle: at most once per PRUNE_EVERY_MS per hub. Each call reads
 * `meta.last_prune_at` first (no lock) and only when due claims the run with
 * a guarded UPDATE, so idle servers never take the write lock and two servers
 * never both run. A stored time in the future (the clock moved back) is due.
 *
 * Each transaction picks its own candidates and deletes them in small
 * batches until TX_BUDGET_MS is spent (no list is carried between
 * transactions, so another writer's changes are always seen), then yields.
 * The run stops when nothing is left or RUN_BUDGET_MS is spent; the next
 * hour goes on. In FK order:
 *   1. whole threads whose newest message is older than the cutoff, unless
 *      a message in them is an open question still waiting (wait_until >
 *      now) or to a live agent, or unread by a live agent; and never the
 *      thread holding max(rowid): rowids are delivery cursors, and deleting
 *      the newest row would let SQLite hand its rowid out again;
 *   2. claims released before the cutoff, or held by a session that ended
 *      before it, that no remaining message is about;
 *   3. sessions ended more than a day ago that no remaining message or
 *      claim refers to. A session that sent, received or claimed anything
 *      is kept while those rows are, which is the retention period.
 * Never VACUUM (guard: no-vacuum.test.ts).
 */
import { z } from '../z';

import type { HubContext } from '../context';
import { decodeRow } from '../db/rows';
import { withImmediateTx } from '../db/tx';
import { DAY_MS, QUIET_SESSION_RETENTION_DAYS } from '../retention';

export const PRUNE_EVERY_MS = 60 * 60_000;
export const TX_BUDGET_MS = 50;
export const RUN_BUDGET_MS = 1_000;
/** Rows per DELETE: small enough that one batch stays far inside TX_BUDGET_MS. */
export const PRUNE_BATCH = 100;

export interface PruneOptions {
  retentionDays: number;
  /** Monotonic ms for the budgets; tests inject one. Default performance.now. */
  clock?: () => number;
  /** Between transactions, so other agents' writes get the lock. Default: one macrotask. */
  yieldFn?: () => Promise<void>;
}

export interface PruneResult {
  ran: boolean;
  transactions: number;
  messages: number;
  claims: number;
  agents: number;
  /** False when the run budget ran out with rows left. */
  done: boolean;
}

const LastPrune = z.object({ value: z.int() });
const NOT_RUN: PruneResult = { ran: false, transactions: 0, messages: 0, claims: 0, agents: 0, done: true };

const OLD_THREADS = `
  SELECT m.thread_id AS thread_id FROM messages m
  GROUP BY m.thread_id
  HAVING max(m.created_at) < :cutoff
     AND max(m.rowid) < (SELECT max(rowid) FROM messages)
     AND sum(CASE WHEN m.closed_at IS NULL AND (
           (m.kind = 'question' AND (m.wait_until > :now
              OR EXISTS (SELECT 1 FROM agents a WHERE a.session_id = m.to_session AND a.ended_at IS NULL)))
           OR (m.read_at IS NULL
              AND EXISTS (SELECT 1 FROM agents a WHERE a.session_id = m.to_session AND a.ended_at IS NULL)))
         THEN 1 ELSE 0 END) = 0
  LIMIT :batch`;

const OLD_CLAIMS = `
  SELECT c.id FROM claims c
  WHERE (c.released_at < :cutoff
         OR EXISTS (SELECT 1 FROM agents a WHERE a.session_id = c.session_id AND a.ended_at < :cutoff))
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.about_claim_id = c.id)
  LIMIT :batch`;

const OLD_AGENTS = `
  SELECT a.session_id FROM agents a
  WHERE a.ended_at < :quiet
    AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.from_session = a.session_id OR m.to_session = a.session_id)
    AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.session_id = a.session_id)
  LIMIT :batch`;

/** Read, then claim the hour with a guarded write; false if not due or another server won. */
function claimRun(ctx: HubContext, now: number): boolean {
  const db = ctx.db();
  const row = db.prepare("SELECT value FROM meta WHERE key = 'last_prune_at'").get();
  const last = row ? decodeRow(LastPrune, row, 'meta').value : 0;
  if (now - last < PRUNE_EVERY_MS && last <= now) return false;
  return withImmediateTx(db, () =>
    Number(
      db
        .prepare(
          `UPDATE meta SET value = :now
           WHERE key = 'last_prune_at' AND (value <= :now - :every OR value > :now)`,
        )
        .run({ now, every: PRUNE_EVERY_MS }).changes,
    ) === 1,
  );
}

interface Counts {
  messages: number;
  claims: number;
  agents: number;
}

/** One transaction: batches in FK order until the budget is spent or a full pass deletes nothing. */
function pruneStep(ctx: HubContext, params: { now: number; cutoff: number; quiet: number }, deadline: number, clock: () => number): Counts & { more: boolean } {
  const db = ctx.db();
  const counts: Counts = { messages: 0, claims: 0, agents: 0 };
  const batch = PRUNE_BATCH;
  return withImmediateTx(db, () => {
    for (;;) {
      const messages = Number(
        db.prepare(`DELETE FROM messages WHERE thread_id IN (${OLD_THREADS})`).run({ now: params.now, cutoff: params.cutoff, batch }).changes,
      );
      const claims = Number(db.prepare(`DELETE FROM claims WHERE id IN (${OLD_CLAIMS})`).run({ cutoff: params.cutoff, batch }).changes);
      const agents = Number(db.prepare(`DELETE FROM agents WHERE session_id IN (${OLD_AGENTS})`).run({ quiet: params.quiet, batch }).changes);
      counts.messages += messages;
      counts.claims += claims;
      counts.agents += agents;
      if (messages + claims + agents === 0) return { ...counts, more: false };
      if (clock() >= deadline) return { ...counts, more: true };
    }
  });
}

const nextMacrotask = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function pruneOld(ctx: HubContext, opts: PruneOptions): Promise<PruneResult> {
  const now = ctx.now();
  if (!claimRun(ctx, now)) return NOT_RUN;
  const clock = opts.clock ?? (() => performance.now());
  const yieldFn = opts.yieldFn ?? nextMacrotask;
  const params = {
    now,
    cutoff: now - opts.retentionDays * DAY_MS,
    quiet: now - Math.min(opts.retentionDays, QUIET_SESSION_RETENTION_DAYS) * DAY_MS,
  };
  const result: PruneResult = { ran: true, transactions: 0, messages: 0, claims: 0, agents: 0, done: false };
  const runDeadline = clock() + RUN_BUDGET_MS;
  for (;;) {
    const step = pruneStep(ctx, params, Math.min(clock() + TX_BUDGET_MS, runDeadline), clock);
    result.transactions++;
    result.messages += step.messages;
    result.claims += step.claims;
    result.agents += step.agents;
    if (!step.more) return { ...result, done: true };
    if (clock() >= runDeadline) return result;
    await yieldFn();
  }
}
