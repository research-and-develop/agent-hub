/**
 * Migration 005 must not break a v4 MCP server that is still running (or a v4
 * hook process): its connection opened before the upgrade and keeps issuing
 * v4 statements on the v5 schema. The statements below are FROZEN copies of
 * what the v4 code issues for the one table 005 changes: do not update them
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

function v4Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, 4));
  return db;
}

describe('v4 → v5', () => {
  it('keeps every row and leaves server_build NULL', () => {
    const db = v4Db();
    seedAgent(db, { name: 'alpha', project: 'D:\\dev\\repo\\.git' });
    seedAgent(db, { name: 'beta', endedAt: 5_000 });
    const before = db.prepare('SELECT * FROM agents ORDER BY rowid').all();
    expect(migrate(db, MIGRATIONS.slice(0, 5))).toBe(5);
    expect(db.prepare('SELECT * FROM agents ORDER BY rowid').all()).toEqual(before.map((r) => ({ ...r, server_build: null })));
  });

  it('the new column is nullable with no default', () => {
    const column = openTestHubDb().prepare(`SELECT "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info('agents') WHERE name = 'server_build'`).get();
    expect({ ...column }).toEqual({ nn: 0, dflt: null });
  });

  it('a v4 build on a v5 file gets SCHEMA_TOO_NEW and changes nothing', () => {
    const db = openTestHubDb();
    expect(() => migrate(db, MIGRATIONS.slice(0, 4))).toThrow(expect.objectContaining({ code: 'SCHEMA_TOO_NEW' }) as HubError);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
  });

  it('rejects an empty build', () => {
    const db = openTestHubDb();
    expect(() => db.prepare("UPDATE agents SET server_build = '' WHERE session_id = ?").run(seedAgent(db))).toThrow(/agents_server_build_ck/);
  });
});

describe('frozen v4 statements still succeed on a v5 DB', () => {
  const db = openTestHubDb();
  const id = newSessionId();
  const now = 10_000;
  const fields = {
    id, name: 'fresh', kind: 'claude-code', task: 't', worktree: 'D:\\dev\\repo', branch: null, head: null, pid: 77, now,
    harness: 'claude-code', harnessPid: 900, harnessVersion: '2.1.357', project: 'd:\\dev\\repo\\.git', nameAuto: 1,
  };
  const cases: [string, string, Record<string, string | number | null>][] = [
    [
      'register: insert',
      `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at,
         harness, harness_pid, harness_version, project, name_auto)
       VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now, :harness, :harnessPid, :harnessVersion, :project, :nameAuto)`,
      fields,
    ],
    [
      'register: rename / revive',
      `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
         head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL, harness = coalesce(:harness, harness),
         harness_pid = :harnessPid, harness_version = coalesce(:harnessVersion, harness_version), project = :project,
         name_auto = :nameAuto
       WHERE session_id = :id`,
      { ...fields, name: 'fresh2', nameAuto: 0 },
    ],
    ['sweep: end session', 'UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL', { id, now }],
  ];

  // In order: each statement builds on the rows the previous ones wrote.
  it.each(cases)('%s', (_label, sql, params) => {
    expect(Number(db.prepare(sql).run(params).changes)).toBe(1); // a no-op would prove nothing
  });
});
