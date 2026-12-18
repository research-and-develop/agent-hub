import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { HubError } from '../errors';
import { LATEST_SCHEMA_VERSION, migrate, schemaVersion } from './migrate';
import { MIGRATIONS } from './migrations';
import { openHubDb, openTestHubDb } from './open';
import { seedAgent } from './testSeed';

const stripSqlComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

const tableBodies = (sql: string) =>
  [...stripSqlComments(sql).matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\)\s*(STRICT)?;/g)].map((m) => ({
    table: m[1] ?? '',
    body: m[2] ?? '',
    strict: m[3] === 'STRICT',
  }));

describe('migration list', () => {
  it('versions are contiguous from 1 and names unique', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
    expect(new Set(MIGRATIONS.map((m) => m.name)).size).toBe(MIGRATIONS.length);
  });

  describe.each(MIGRATIONS.map((m) => [`${m.version}_${m.name}`, m.sql] as const))('%s', (_label, sql) => {
    it('every table is STRICT', () => {
      for (const t of tableBodies(sql)) expect(t.strict, t.table).toBe(true);
    });

    it('every table constraint is named <table>_<what>_<pk|fk|ck|uq>', () => {
      for (const { table, body } of tableBodies(sql)) {
        const kinds = [...body.matchAll(/\b(CHECK|PRIMARY KEY|FOREIGN KEY|UNIQUE)\b/g)].length;
        const named = [...body.matchAll(/CONSTRAINT (\w+) (CHECK|PRIMARY KEY|FOREIGN KEY|UNIQUE)\b/g)];
        expect(named.length, `${table}: an unnamed constraint`).toBe(kinds);
        for (const [, name] of named) expect(name).toMatch(new RegExp(`^${table}_[a-z0-9_]+_(pk|fk|ck|uq)$|^${table}_pk$`));
      }
    });

    it('every ADD COLUMN constraint is named <table>_<what>_<ck|fk|uq>', () => {
      for (const [, table, rest] of stripSqlComments(sql).matchAll(/ALTER TABLE (\w+) ADD COLUMN ([^;]*);/g)) {
        const kinds = [...(rest ?? '').matchAll(/\b(CHECK|UNIQUE|REFERENCES)\b/g)].length;
        const named = [...(rest ?? '').matchAll(/CONSTRAINT (\w+) (CHECK|UNIQUE|REFERENCES)\b/g)];
        expect(named.length, `${table}: an unnamed column constraint in "${rest}"`).toBe(kinds);
        for (const [, name] of named) expect(name).toMatch(new RegExp(`^${table}_[a-z0-9_]+_(ck|fk|uq)$`));
      }
    });

    it('every index is named <table>_<what>_<idx|uq>', () => {
      for (const m of stripSqlComments(sql).matchAll(/CREATE (UNIQUE )?INDEX (\w+) ON (\w+)/g)) {
        const [, unique, name, table] = m;
        expect(name).toMatch(new RegExp(`^${table}_[a-z0-9_]+_${unique ? 'uq' : 'idx'}$`));
      }
    });
  });
});

describe('migrate', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('brings a fresh DB to the latest version and is idempotent', () => {
    const db = openTestHubDb();
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(migrate(db)).toBe(LATEST_SCHEMA_VERSION);
  });

  it('refuses a DB newer than this build, without touching it', () => {
    const db = openTestHubDb();
    db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
    expect(() => migrate(db)).toThrow(HubError);
    try {
      migrate(db);
    } catch (e) {
      expect((e as HubError).code).toBe('SCHEMA_TOO_NEW');
    }
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION + 1);
  });

  it('two agents opening the same new file both end up migrated', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-'));
    dirs.push(dir);
    const file = path.join(dir, 'nested', 'hub.db');
    const a = openHubDb(file);
    const b = openHubDb(file);
    expect([schemaVersion(a), schemaVersion(b)]).toEqual([LATEST_SCHEMA_VERSION, LATEST_SCHEMA_VERSION]);
    expect((a.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    a.close();
    b.close();
  });

  it('a raw connection without the pragmas still sees the schema (no per-connection DDL)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-'));
    dirs.push(dir);
    const file = path.join(dir, 'hub.db');
    openHubDb(file).close();
    const raw = new DatabaseSync(file);
    expect(schemaVersion(raw)).toBe(LATEST_SCHEMA_VERSION);
    raw.close();
  });
});

describe('the schema enforces its invariants', () => {
  it('named CHECKs report their name', () => {
    const db = openTestHubDb();
    const a = seedAgent(db);
    const b = seedAgent(db);
    const insert = (to: string, waitUntil: number | null) =>
      db
        .prepare(
          `INSERT INTO messages (id, thread_id, from_session, to_session, kind, body, created_at, wait_until)
           VALUES ('m1', 't1', :a, :to, 'notice', 'hi', 1, :wait)`,
        )
        .run({ a, to, wait: waitUntil });
    expect(() => insert(b, 2)).toThrow(/messages_wait_only_question_ck/);
    expect(() => insert(a, null)).toThrow(/messages_not_to_self_ck/);
  });

  it('a close reason comes with a close time, and only known reasons', () => {
    const db = openTestHubDb();
    const a = seedAgent(db);
    const b = seedAgent(db);
    const insert = (closedAt: number | null, reason: string | null) =>
      db
        .prepare(
          `INSERT INTO messages (id, thread_id, from_session, to_session, kind, body, created_at, closed_at, closed_reason)
           VALUES (lower(hex(randomblob(16))), 't1', :a, :b, 'notice', 'hi', 1, :closedAt, :reason)`,
        )
        .run({ a, b, closedAt, reason });
    expect(() => insert(5, null)).toThrow(/messages_closed_pair_ck/);
    expect(() => insert(5, 'forgotten')).toThrow(/messages_closed_reason_ck/);
    expect(() => insert(5, 'answered')).not.toThrow();
  });

  it('foreign keys are on', () => {
    const db = openTestHubDb();
    expect(() =>
      db
        .prepare(
          `INSERT INTO claims (id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at)
           VALUES ('c1', 'no-such-session', 'src/a.ts', 'file', 'src/a.ts', 'r', 1, 2)`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('at most one live session holds a name', () => {
    const db = openTestHubDb();
    seedAgent(db, { name: 'public-api', endedAt: 5_000 });
    seedAgent(db, { name: 'public-api' });
    expect(() => seedAgent(db, { name: 'public-api' })).toThrow(/UNIQUE/);
  });

  it('STRICT rejects a wrongly-typed column', () => {
    const db = openTestHubDb();
    const s = seedAgent(db);
    expect(() => db.prepare(`UPDATE agents SET pid = 'abc' WHERE session_id = :s`).run({ s })).toThrow(/cannot store TEXT/);
  });
});
