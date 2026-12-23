/**
 * Migration 004 must not break a v3 MCP server that is still running (or a
 * v3 hook process): its connection opened before the upgrade and keeps
 * issuing v3 statements on the v4 schema. The statements below are FROZEN
 * copies of what the v3 code issues (register, turn, claim, send) — do not
 * update them when the live code changes.
 */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import type { HubError } from '../errors';
import { newClaimId, newMessageId, newSessionId } from '../schemas';
import { migrate, schemaVersion } from './migrate';
import { MIGRATIONS } from './migrations';
import { openTestHubDb } from './open';
import { seedAgent, seedClaim, seedMessage } from './testSeed';

function v3Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, 3));
  return db;
}

const V3_AGENT_COLUMNS =
  'session_id, name, kind, pid, worktree, branch, head_sha, task, delivery, started_at, heartbeat_at, ended_at, ' +
  'harness, harness_pid, harness_version, waiter_pid, waiter_seen_at, waiter_asked_at, nudged_upto, stop_held_upto, hook_seen_at, ' +
  'turn_id, stop_held_turn';
const V3_CLAIM_COLUMNS = 'id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at, released_at';

describe('v3 → v4', () => {
  it('keeps every row, leaves the new columns NULL and seeds last_prune_at = 0', () => {
    const db = v3Db();
    expect(schemaVersion(db)).toBe(3);
    const a = seedAgent(db, { name: 'alpha' });
    const b = seedAgent(db, { name: 'beta', endedAt: 5_000 });
    db.prepare('UPDATE agents SET harness = ?, harness_pid = ?, turn_id = ? WHERE session_id = ?').run('claude-code', 77, 'p1', a);
    seedClaim(db, a);
    seedClaim(db, a, { target: 'res:port/5173' });
    seedMessage(db, a, b, { kind: 'question' });
    const agents = db.prepare(`SELECT ${V3_AGENT_COLUMNS} FROM agents ORDER BY rowid`).all();
    const claims = db.prepare(`SELECT ${V3_CLAIM_COLUMNS} FROM claims ORDER BY rowid`).all();
    expect(migrate(db, MIGRATIONS.slice(0, 4))).toBe(4);
    expect(db.prepare(`SELECT ${V3_AGENT_COLUMNS} FROM agents ORDER BY rowid`).all()).toEqual(agents);
    expect(db.prepare(`SELECT ${V3_CLAIM_COLUMNS} FROM claims ORDER BY rowid`).all()).toEqual(claims);
    expect(db.prepare('SELECT DISTINCT project, name_auto FROM agents').all()).toEqual([{ project: null, name_auto: null }]);
    expect(db.prepare('SELECT DISTINCT project FROM claims').all()).toEqual([{ project: null }]);
    expect(db.prepare('SELECT key, value FROM meta').all()).toEqual([{ key: 'last_prune_at', value: 0 }]);
  });

  it('every new column is nullable with no default', () => {
    const db = openTestHubDb();
    const columns = (table: string) =>
      new Map(
        db
          .prepare(`SELECT name, "notnull" AS nn, dflt_value AS dflt FROM pragma_table_info('${table}')`)
          .all()
          .map((r) => [String(r.name), { nn: r.nn, dflt: r.dflt }]),
      );
    for (const [table, name] of [['agents', 'project'], ['agents', 'name_auto'], ['claims', 'project']] as const) {
      expect(columns(table).get(name), `${table}.${name}`).toEqual({ nn: 0, dflt: null });
    }
  });

  it('a v3 build on a v4 file gets SCHEMA_TOO_NEW and changes nothing', () => {
    const db = openTestHubDb();
    expect(() => migrate(db, MIGRATIONS.slice(0, 3))).toThrow(expect.objectContaining({ code: 'SCHEMA_TOO_NEW' }) as HubError);
    expect(schemaVersion(db)).toBe(MIGRATIONS.length);
  });
});

describe('frozen v3 statements still succeed on a v4 DB', () => {
  const db = openTestHubDb();
  const live = seedAgent(db, { name: 'live' });
  const peer = seedAgent(db, { name: 'peer' });
  const fresh = newSessionId();
  const now = 10_000;
  const fields = {
    name: 'fresh', kind: 'claude-code', task: 't', worktree: 'D:\\dev\\repo', branch: null, head: null, pid: 77, now,
    harness: 'claude-code', harnessPid: 900, harnessVersion: '2.1.353',
  };
  const message = newMessageId();
  const cases: [string, string, Record<string, string | number | null>][] = [
    [
      'register: insert',
      `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at,
         harness, harness_pid, harness_version)
       VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now, :harness, :harnessPid, :harnessVersion)`,
      { ...fields, id: fresh },
    ],
    [
      'register: rename / revive',
      `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
         head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL, harness = coalesce(:harness, harness),
         harness_pid = :harnessPid, harness_version = coalesce(:harnessVersion, harness_version)
       WHERE session_id = :id`,
      { ...fields, name: 'fresh2', id: fresh },
    ],
    ['turn: note', 'UPDATE agents SET turn_id = :turn WHERE session_id = :session AND turn_id IS NOT :turn', { session: live, turn: 'p1' }],
    ['turn: hold', 'UPDATE agents SET stop_held_turn = :turn WHERE session_id = :session', { session: live, turn: 'p1' }],
    [
      'claim',
      `INSERT INTO claims (id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at)
       VALUES (:id, :me, :key, :kind, :path, :reason, :now, :expires)`,
      { id: newClaimId(), me: live, key: 'src/a.ts', kind: 'file', path: 'src/a.ts', reason: 'r', now, expires: now + 60_000 },
    ],
    [
      'send',
      `INSERT INTO messages (id, thread_id, from_session, to_session, kind, about_key, about_claim_id, body, sender_head, reply_to, created_at, wait_until)
       VALUES (:id, :thread, :from, :to, :kind, :about, :claim, :body, :head, :replyTo, :now, :waitUntil)`,
      { id: message, thread: message, from: live, to: peer, kind: 'notice', about: null, claim: null, body: 'hi', head: null, replyTo: null, now, waitUntil: null },
    ],
    ['sweep: end session', 'UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL', { id: live, now }],
  ];

  // In order: each statement builds on the rows the previous ones wrote.
  it.each(cases)('%s', (_label, sql, params) => {
    expect(Number(db.prepare(sql).run(params).changes)).toBeGreaterThan(0); // a no-op would prove nothing
  });
});

describe('004 constraints', () => {
  it.each([
    ['an empty agents.project', 'UPDATE agents SET project = ? WHERE session_id = ?', '', /agents_project_ck/],
    ['name_auto other than 0/1', 'UPDATE agents SET name_auto = ? WHERE session_id = ?', 2, /agents_name_auto_ck/],
  ])('rejects %s', (_label, sql, value, name) => {
    const db = openTestHubDb();
    expect(() => db.prepare(sql).run(value, seedAgent(db))).toThrow(name);
  });

  it('rejects an empty claims.project', () => {
    const db = openTestHubDb();
    const claim = seedClaim(db, seedAgent(db));
    expect(() => db.prepare('UPDATE claims SET project = ? WHERE id = ?').run('', claim)).toThrow(/claims_project_ck/);
  });

  it('meta keys are unique and non-empty', () => {
    const db = openTestHubDb();
    expect(() => db.prepare("INSERT INTO meta (key, value) VALUES ('last_prune_at', 1)").run()).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => db.prepare("INSERT INTO meta (key, value) VALUES ('', 1)").run()).toThrow(/meta_key_ck/);
  });

  it('seeds can write a project, and rows decode it', () => {
    const db = openTestHubDb();
    const a = seedAgent(db, { project: 'D:\\dev\\repo\\.git' });
    seedClaim(db, a, { project: 'D:\\dev\\repo\\.git' });
    const expected = process.platform === 'win32' ? 'd:\\dev\\repo\\.git' : 'D:\\dev\\repo\\.git';
    expect(db.prepare('SELECT project FROM agents').get()).toEqual({ project: expected });
    expect(db.prepare('SELECT project FROM claims').get()).toEqual({ project: expected });
  });
});
