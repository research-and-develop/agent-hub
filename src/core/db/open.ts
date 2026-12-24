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
import type { DatabaseSync } from 'node:sqlite';

import { HubError, isHubError } from '../errors';
import type { Logger } from '../log';
import { LATEST_SCHEMA_VERSION, migrate, schemaVersion } from './migrate';

export const BUSY_TIMEOUT_MS = 5_000;
/** A hook runs on every agent tool call: it gives up fast and fails open. */
export const HOOK_BUSY_TIMEOUT_MS = 500;

/**
 * How a context opens its DB. `null` means "no hub file yet" (hooks only);
 * a HubError (HUB_UNAVAILABLE, SCHEMA_TOO_NEW) says why there is no usable one.
 */
export type DbOpener = (file: string, log: Logger) => DatabaseSync | null;

/** Tries for the first open of a new file: sessions starting together race on the WAL switch. */
export const FIRST_OPEN_TRIES = 5;

/**
 * Loaded on use, never imported: an older Node has no node:sqlite, and an
 * import of it would crash before the entry can say so (../nodeVersion.ts).
 */
const openFile = (file: string): DatabaseSync => new (process.getBuiltinModule('node:sqlite').DatabaseSync)(file);

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const isBusy = (e: unknown) => e instanceof Error && 'errcode' in e && (e.errcode === 5 || e.errcode === 6); // SQLITE_BUSY, SQLITE_LOCKED
const reason = (e: unknown) => (e instanceof Error ? ('code' in e && typeof e.code === 'string' ? `${e.code}: ` : '') + e.message : String(e));

function unavailable(what: string, where: string, e: unknown): HubError {
  return new HubError(
    'HUB_UNAVAILABLE',
    `Can't use the agent-hub ${what} ${where} (${reason(e)}). Make it writable, or set AGENT_HUB_DB to a writable file path; a sandboxed agent may not be allowed to write there.`,
    { path: where, why: 'unwritable' },
  );
}

function connect(file: string, inMemory: boolean): DatabaseSync {
  const db = openFile(file);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    if (!inMemory) {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
    }
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

/**
 * The MCP server's and the CLI's open: creates the folder and the file,
 * switches to WAL and migrates. Filesystem failures become HUB_UNAVAILABLE
 * naming the folder or file and AGENT_HUB_DB; SCHEMA_TOO_NEW passes through.
 */
export function openHubDb(file: string): DatabaseSync {
  const inMemory = file === ':memory:';
  const fresh = !inMemory && !existsSync(file);
  if (!inMemory) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
    } catch (e) {
      throw unavailable('folder', path.dirname(file), e);
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return connect(file, inMemory);
    } catch (e) {
      if (fresh && isBusy(e) && attempt < FIRST_OPEN_TRIES) {
        sleepSync(25 * attempt + Math.floor(Math.random() * 25));
        continue;
      }
      throw isHubError(e) ? e : unavailable('database', file, e);
    }
  }
}

/**
 * The hook's open: an existing hub at exactly this build's schema, or null.
 *
 * It never creates the file or its directory, never migrates (only the MCP
 * server does) and sets no journal mode (WAL is stored in the file). So it
 * takes no lock: an agent mid-transaction never delays a hook. `synchronous`
 * is per connection, so it is set here too (no fsync per cursor commit).
 * Null for a missing or unreadable file; another schema version throws
 * HUB_UNAVAILABLE with `{ why: 'schema', found, known }`, so SessionStart can
 * say why hooks are off. Every reason is logged once; the caller fails open.
 */
export function openForHook(file: string, log: Logger): DatabaseSync | null {
  if (file === ':memory:' || !existsSync(file)) {
    log.debug('no hub database here; hook does nothing', { path: file });
    return null;
  }
  let db: DatabaseSync | undefined;
  try {
    db = openFile(file);
    db.exec(`PRAGMA busy_timeout = ${HOOK_BUSY_TIMEOUT_MS}`);
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA foreign_keys = ON');
    const current = schemaVersion(db);
    if (current !== LATEST_SCHEMA_VERSION) {
      log.warn(`hub schema ${current}, this hook build knows ${LATEST_SCHEMA_VERSION}: rebuild agent-hub or restart the agent`, {
        path: file,
      });
      db.close();
      db = undefined;
      throw new HubError(
        'HUB_UNAVAILABLE',
        `The hub database is at schema ${current} but this hook build knows ${LATEST_SCHEMA_VERSION}.`,
        { path: file, why: 'schema', found: current, known: LATEST_SCHEMA_VERSION },
      );
    }
    return db;
  } catch (e) {
    if (isHubError(e)) throw e;
    log.warn('hub database could not be opened; hook does nothing', { path: file, error: (e as Error).message });
    db?.close();
    return null;
  }
}

/** Run `fn` with another wait for locks on this connection, and give it its own back. */
export function withBusyTimeout<T>(db: DatabaseSync, ms: number, fn: () => T): T {
  const before = Number(db.prepare('PRAGMA busy_timeout').get()?.timeout ?? BUSY_TIMEOUT_MS);
  db.exec(`PRAGMA busy_timeout = ${ms}`);
  try {
    return fn();
  } finally {
    db.exec(`PRAGMA busy_timeout = ${before}`);
  }
}

/** A migrated, isolated in-memory hub — the `withTestTx` of this repo. */
export function openTestHubDb(): DatabaseSync {
  return openHubDb(':memory:');
}
