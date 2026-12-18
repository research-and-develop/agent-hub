/**
 * Opening the hub DB: node:sqlite (built into Node — no native build), WAL so
 * readers never block the writer, a busy timeout so concurrent agents queue
 * instead of failing, foreign keys on (SQLite defaults them OFF).
 *
 * Every agent opens its own connection from its own process; there is no
 * daemon. That is the whole concurrency model.
 */
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { Logger } from '../log';
import { LATEST_SCHEMA_VERSION, migrate, schemaVersion } from './migrate';

export const BUSY_TIMEOUT_MS = 5_000;
/** A hook runs on every agent tool call: it gives up fast and fails open. */
export const HOOK_BUSY_TIMEOUT_MS = 500;

/** How a context opens its DB. `null` means "no usable hub here" (hooks only). */
export type DbOpener = (file: string, log: Logger) => DatabaseSync | null;

export function openHubDb(file: string): DatabaseSync {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  if (!inMemory) {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
  }
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}

/**
 * The hook's open: an existing hub at exactly this build's schema, or null.
 *
 * It never creates the file or its directory, never migrates (only the MCP
 * server does) and sets no journal mode (WAL is stored in the file). So it
 * takes no lock: an agent mid-transaction never delays a hook. `synchronous`
 * is per connection, so it is set here too (no fsync per cursor commit).
 * Every reason for null is logged once; the caller just fails open.
 */
export function openForHook(file: string, log: Logger): DatabaseSync | null {
  if (file === ':memory:' || !existsSync(file)) {
    log.debug('no hub database here; hook does nothing', { path: file });
    return null;
  }
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file);
    db.exec(`PRAGMA busy_timeout = ${HOOK_BUSY_TIMEOUT_MS}`);
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    const current = schemaVersion(db);
    if (current !== LATEST_SCHEMA_VERSION) {
      log.warn(`hub schema ${current}, this hook build knows ${LATEST_SCHEMA_VERSION}: rebuild agent-hub or restart the agent`, {
        path: file,
      });
      db.close();
      return null;
    }
    return db;
  } catch (e) {
    log.warn('hub database could not be opened; hook does nothing', { path: file, error: (e as Error).message });
    db?.close();
    return null;
  }
}

/** A migrated, isolated in-memory hub — the `withTestTx` of this repo. */
export function openTestHubDb(): DatabaseSync {
  return openHubDb(':memory:');
}
