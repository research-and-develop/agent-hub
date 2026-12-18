import type { DatabaseSync } from 'node:sqlite';

import { HubError } from '../errors';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from './migrations';
import { withImmediateTx } from './tx';

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}

function schemaTooNew(current: number, latest: number): HubError {
  return new HubError(
    'SCHEMA_TOO_NEW',
    `The hub database is at schema ${current} but this agent-hub build only knows ${latest}. Update agent-hub for this agent.`,
    { current, supported: latest },
  );
}

/**
 * Bring the DB to LATEST_SCHEMA_VERSION. Safe when several agents start at
 * once: the version is re-read inside an IMMEDIATE transaction, so only the
 * first one applies a migration and the rest see it done.
 *
 * A current DB is checked with one read and NO transaction: every open runs
 * this, and taking the hub-wide write lock just to find nothing to do would
 * queue every agent behind whichever one is writing.
 *
 * A DB NEWER than this build is refused, not touched: an older hub binary
 * (another agent's stale install) must not write rows a newer schema
 * doesn't expect.
 */
export function migrate(db: DatabaseSync, migrations: readonly Migration[] = MIGRATIONS): number {
  const latest = migrations.length ? Math.max(...migrations.map((m) => m.version)) : 0;
  const before = schemaVersion(db);
  if (before === latest) return before;
  if (before > latest) throw schemaTooNew(before, latest);
  for (const m of migrations) {
    withImmediateTx(db, () => {
      const current = schemaVersion(db);
      if (current > latest) throw schemaTooNew(current, latest);
      if (current >= m.version) return;
      db.exec(m.sql);
      // PRAGMA takes no bind parameters; the value is our own integer.
      db.exec(`PRAGMA user_version = ${Number(m.version)}`);
    });
  }
  return schemaVersion(db);
}

export { LATEST_SCHEMA_VERSION };
