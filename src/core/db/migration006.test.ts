/**
 * Migration 006 must not break a v5 MCP server that is still running (or a v5
 * hook process): its connection opened before the upgrade and keeps issuing
 * v5 statements on the v6 schema. The statements below are FROZEN copies of
 * what the v5 code issues for the one table 006 changes: do not update them
 * when the live code changes.
 */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import type { HubError } from '../errors';
import { newSessionId } from '../schemas';
import { migrate, schemaVersion } from './migrate';
import { MIGRATIONS } from './migrations';
import { openTestHubDb } from './open';
import { seedAgent } from './testSeed';

const COLUMNS = ['title', 'title_set', 'name_from'] as const;

function v5Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, 5));
  return db;
}
const formerNames = (db: DatabaseSync) => db.prepare('SELECT name, session_id FROM former_names ORDER BY name').all().map((r) => ({ ...r }));

describe('v5 → v6', () => {
  it('keeps every row and leaves the new columns NULL', () => {
    const db = v5Db();
    seedAgent(db, { name: 'alpha', project: 'D:\\dev\\repo\\.git' });
    seedAgent(db, { name: 'beta', endedAt: 5_000 });
    const before = db.prepare('SELECT * FROM agents ORDER BY rowid').all();
    expect(migrate(db, MIGRATIONS.slice(0, 6))).toBe(6);
    expect(db.prepare('SELECT * FROM agents ORDER BY rowid').all()).toEqual(before.map((r) => ({ ...r, title: null, title_set: null, name_from: null })));
    expect(formerNames(db)).toEqual([]);
  });

  it.each(COLUMNS)('%s is nullable with no default', (name) => {
    const column = openTestHubDb().prepare(`SELECT "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info('agents') WHERE name = ?`).get(name);
    expect({ ...column }).toEqual({ nn: 0, dflt: null });
  });

  it('a v5 build on a v6 file gets SCHEMA_TOO_NEW and changes nothing', () => {
    const db = openTestHubDb();
    expect(() => migrate(db, MIGRATIONS.slice(0, 5))).toThrow(expect.objectContaining({ code: 'SCHEMA_TOO_NEW' }) as HubError);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
  });

  it.each([
    ['title', '', /agents_title_ck/],
    ['title', 'x'.repeat(201), /agents_title_ck/],
    ['title_set', '', /agents_title_set_ck/],
    ['name_from', 'user', /agents_name_from_ck/],
  ])('rejects %s = %j', (column, value, constraint) => {
    const db = openTestHubDb();
    const id = seedAgent(db);
    expect(() => db.prepare(`UPDATE agents SET ${column} = ? WHERE session_id = ?`).run(value, id)).toThrow(constraint);
  });

  it('a title of 200 astral characters fits', () => {
    const db = openTestHubDb();
    const id = seedAgent(db);
    expect(Number(db.prepare('UPDATE agents SET title = ? WHERE session_id = ?').run('😀'.repeat(200), id).changes)).toBe(1);
  });

  it('a former name leads to one session, which has to exist', () => {
    const db = openTestHubDb();
    const insert = db.prepare('INSERT INTO former_names (name, session_id) VALUES (?, ?)');
    insert.run('old', seedAgent(db));
    expect(() => insert.run('old', seedAgent(db))).toThrow(/UNIQUE/);
    expect(() => insert.run('older', newSessionId())).toThrow(/FOREIGN KEY/);
  });
});

describe('frozen v5 statements still succeed on a v6 DB', () => {
  const db = openTestHubDb();
  const id = newSessionId();
  const now = 10_000;
  const fields = {
    id, name: 'fresh', kind: 'claude-code', task: 't', worktree: 'D:\\dev\\repo', branch: null, head: null, pid: 77, now,
    harness: 'claude-code', harnessPid: 900, harnessVersion: '2.1.357', project: 'd:\\dev\\repo\\.git', nameAuto: 1, serverBuild: '0123456789ab',
  };
  const cases: [string, string, Record<string, string | number | null>][] = [
    [
      'register: insert',
      `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at,
         harness, harness_pid, harness_version, project, name_auto, server_build)
       VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now, :harness, :harnessPid, :harnessVersion, :project, :nameAuto, :serverBuild)`,
      fields,
    ],
    [
      'register: rename / revive',
      `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
         head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL, harness = coalesce(:harness, harness),
         harness_pid = :harnessPid, harness_version = coalesce(:harnessVersion, harness_version), project = :project,
         name_auto = :nameAuto, server_build = :serverBuild
       WHERE session_id = :id`,
      { ...fields, name: 'fresh2', nameAuto: 0 },
    ],
    ['sweep: end session', 'UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL', { id, now }],
    [
      'prune: the session goes, and its former names with it',
      `DELETE FROM agents WHERE session_id IN (
         SELECT a.session_id FROM agents a
         WHERE a.ended_at < :quiet
           AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.from_session = a.session_id OR m.to_session = a.session_id)
           AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.session_id = a.session_id)
         LIMIT :batch)`,
      { quiet: now + 1, batch: 100 },
    ],
  ];

  // In order: each statement builds on the rows the previous ones wrote.
  it.each(cases)('%s', (label, sql, params) => {
    if (label.startsWith('prune')) db.prepare('INSERT INTO former_names (name, session_id) VALUES (?, ?)').run('fresh', id); // a v6 hook renamed it
    expect(Number(db.prepare(sql).run(params).changes)).toBe(1); // a no-op would prove nothing
    if (label.startsWith('prune')) expect(formerNames(db)).toEqual([]);
  });
});
