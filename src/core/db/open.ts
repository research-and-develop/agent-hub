/**
 * Opening the hub DB: node:sqlite (built into Node — no native build), WAL so
 * readers never block the writer, a busy timeout so concurrent agents queue
 * instead of failing, foreign keys on (SQLite defaults them OFF).
 *
 * Every agent opens its own connection from its own process; there is no
 * daemon. That is the whole concurrency model.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from './migrate';

export const BUSY_TIMEOUT_MS = 5_000;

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

/** A migrated, isolated in-memory hub — the `withTestTx` of this repo. */
export function openTestHubDb(): DatabaseSync {
  return openHubDb(':memory:');
}
