/**
 * Transactions. Every write path goes through `withImmediateTx`.
 *
 * IMMEDIATE takes the write lock up front, so two agents racing on the same
 * check-then-write (claim a target, take a name) serialise instead of both
 * passing the check. busy_timeout makes the loser wait, not fail.
 *
 * The callback's RETURN commits; only a THROW rolls back. So a refusal
 * discovered after a write must `throw new HubError(...)` — returning
 * `{ ok: false }` would commit the half-done write.
 */
import type { DatabaseSync } from 'node:sqlite';

export function withImmediateTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
