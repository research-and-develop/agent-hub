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

export interface PollOptions {
  timeoutMs: number;
  pollMs?: number;
  recheckMs?: number;
  signal?: AbortSignal;
}

/** Resolve with the first non-null `check()` result, or null on timeout/abort. */
export async function pollUntil<T>(db: DatabaseSync, check: () => T | null, opts: PollOptions): Promise<T | null> {
  const pollMs = opts.pollMs ?? 1_000;
  const recheckMs = opts.recheckMs ?? 5_000;
  const deadline = Date.now() + opts.timeoutMs;
  let version = dataVersion(db);
  let lastCheck = Date.now();
  const first = check();
  if (first !== null) return first;

  while (Date.now() < deadline && !opts.signal?.aborted) {
    try {
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())), undefined, { signal: opts.signal });
    } catch {
      return null; // aborted
    }
    const v = dataVersion(db);
    if (v !== version || Date.now() - lastCheck >= recheckMs) {
      version = v;
      lastCheck = Date.now();
      const result = check();
      if (result !== null) return result;
    }
  }
  return null;
}
