/**
 * Waiting for another agent's write without a daemon or file watching.
 *
 * `PRAGMA data_version` changes when ANOTHER connection commits, and reading
 * it is nearly free, so the loop runs the real check only after a change —
 * plus every `recheckMs`, for conditions that change with time alone (a
 * deadline passing) or with this connection's own writes. fs.watch on SQLite
 * files is unreliable on Windows and is deliberately not used.
 */
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

export function dataVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA data_version').get() as { data_version: number } | undefined;
  return Number(row?.data_version ?? 0);
}

/** Time for the loop; tests pass a fake one. */
export interface PollClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: PollClock = {
  now: () => Date.now(),
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};

export interface PollOptions {
  timeoutMs: number;
  pollMs?: number;
  recheckMs?: number;
  signal?: AbortSignal;
  clock?: PollClock;
}

/** Resolve with the first non-null `check()` result, or null on timeout/abort. */
export async function pollUntil<T>(db: DatabaseSync, check: () => T | null, opts: PollOptions): Promise<T | null> {
  const pollMs = opts.pollMs ?? 1_000;
  const recheckMs = opts.recheckMs ?? 5_000;
  const clock = opts.clock ?? realClock;
  const deadline = clock.now() + opts.timeoutMs;
  let version = dataVersion(db);
  let lastCheck = clock.now();
  const first = check();
  if (first !== null) return first;

  while (clock.now() < deadline && !opts.signal?.aborted) {
    try {
      await clock.sleep(Math.min(pollMs, Math.max(0, deadline - clock.now())), opts.signal);
    } catch {
      return null; // aborted
    }
    const v = dataVersion(db);
    if (v !== version || clock.now() - lastCheck >= recheckMs) {
      version = v;
      lastCheck = clock.now();
      const result = check();
      if (result !== null) return result;
    }
  }
  return null;
}
