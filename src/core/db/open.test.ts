import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import type { HubError } from '../errors';
import { createLogger } from '../log';
import { testHubContext } from '../testContext';
import { LATEST_SCHEMA_VERSION, migrate, schemaVersion } from './migrate';
import { openForHook, openHubDb } from './open';

/** Well under the 500 ms hook busy timeout: a lock wait would show. */
const HOOK_WAIT_LIMIT_MS = 400;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempFile(name = 'hub.db'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-open-'));
  dirs.push(dir);
  return path.join(dir, name);
}

function testLog() {
  const lines: string[] = [];
  return { lines, log: createLogger('test', { level: 'debug', sink: (l) => lines.push(l) }) };
}

/** Wrap `exec` so a test can see every statement a connection runs. */
function recordExec(db: DatabaseSync): string[] {
  const seen: string[] = [];
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    seen.push(sql);
    exec(sql);
  };
  return seen;
}

/** A connection holding the hub-wide write lock, as an agent mid-transaction does. */
function holdWriteLock(file: string): DatabaseSync {
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN IMMEDIATE');
  return holder;
}

function rawDbAtVersion(file: string, version: number): void {
  const raw = new DatabaseSync(file);
  raw.exec('CREATE TABLE t (x INTEGER) STRICT');
  raw.exec(`PRAGMA user_version = ${version}`);
  raw.close();
}

describe('migrate on a current DB', () => {
  it('reads the version and issues no transaction', () => {
    const file = tempFile();
    openHubDb(file).close();
    const db = new DatabaseSync(file);
    const seen = recordExec(db);
    expect(migrate(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(seen.filter((s) => /\bBEGIN\b/i.test(s))).toEqual([]);
    db.close();
  });

  it('refuses a newer DB without opening a transaction', () => {
    const file = tempFile();
    rawDbAtVersion(file, LATEST_SCHEMA_VERSION + 1);
    const db = new DatabaseSync(file);
    const seen = recordExec(db);
    expect(() => migrate(db)).toThrow(expect.objectContaining({ code: 'SCHEMA_TOO_NEW' }) as HubError);
    expect(seen).toEqual([]);
    db.close();
  });

  it('openHubDb is not delayed by another connection holding the write lock', () => {
    const file = tempFile();
    openHubDb(file).close();
    const holder = holdWriteLock(file);
    const started = Date.now();
    const db = openHubDb(file);
    expect(Date.now() - started).toBeLessThan(2_000); // a lock wait would be BUSY_TIMEOUT_MS (5 s)
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    db.close();
    holder.exec('ROLLBACK');
    holder.close();
  });
});

describe('openForHook', () => {
  it('opens a current hub with the hook pragmas and no migration', () => {
    const file = tempFile();
    openHubDb(file).close();
    const { log } = testLog();
    const db = openForHook(file, log);
    expect(db).not.toBeNull();
    expect(db!.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 1 }); // NORMAL
    expect(db!.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 500 });
    expect(db!.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(db!.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    db!.close();
  });

  it('is not delayed by a held write lock, and can read through it', () => {
    const file = tempFile();
    openHubDb(file).close();
    const holder = holdWriteLock(file);
    const { log } = testLog();
    const started = Date.now();
    const db = openForHook(file, log);
    expect(db).not.toBeNull();
    expect(db!.prepare('SELECT count(*) AS n FROM agents').get()).toEqual({ n: 0 });
    expect(Date.now() - started).toBeLessThan(HOOK_WAIT_LIMIT_MS);
    db!.close();
    holder.exec('ROLLBACK');
    holder.close();
  });

  it('creates nothing for a missing file or directory', () => {
    const file = path.join(tempFile('unused'), '..', 'missing-dir', 'hub.db');
    const { log } = testLog();
    expect(openForHook(file, log)).toBeNull();
    expect(existsSync(path.dirname(file))).toBe(false);
  });

  it.each([
    ['older', 0],
    ['newer', LATEST_SCHEMA_VERSION + 1],
  ])('returns null for an %s schema and says why', (_label, version) => {
    const file = tempFile();
    rawDbAtVersion(file, version);
    const { lines, log } = testLog();
    expect(openForHook(file, log)).toBeNull();
    expect(lines.join('\n')).toContain(`hub schema ${version}, this hook build knows ${LATEST_SCHEMA_VERSION}`);
    const raw = new DatabaseSync(file);
    expect(schemaVersion(raw)).toBe(version); // untouched
    raw.close();
  });

  it('returns null for a file that is not a database', () => {
    const file = tempFile();
    writeFileSync(file, 'not a sqlite file, just text that is long enough to have a header'.repeat(4));
    const { lines, log } = testLog();
    expect(openForHook(file, log)).toBeNull();
    expect(lines.join('\n')).toContain('could not be opened');
  });
});

describe('the context open option', () => {
  it('a hook context reads an existing hub', () => {
    const file = tempFile();
    openHubDb(file).close();
    const ctx = testHubContext({ dbPath: file, open: openForHook });
    expect(schemaVersion(ctx.db())).toBe(LATEST_SCHEMA_VERSION);
    ctx.close();
  });

  it('no usable hub → HUB_UNAVAILABLE, and nothing created', () => {
    const file = path.join(tempFile('unused'), '..', 'nope', 'hub.db');
    const ctx = testHubContext({ dbPath: file, open: openForHook });
    expect(() => ctx.db()).toThrow(expect.objectContaining({ code: 'HUB_UNAVAILABLE' }) as HubError);
    expect(existsSync(path.dirname(file))).toBe(false);
  });
});
