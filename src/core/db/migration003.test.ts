/**
 * Migration 003 must not break a v2 MCP server that is still running: its
 * connection opened before the upgrade and keeps issuing v2 statements on
 * the v3 schema. The statements below are FROZEN copies of what the v2 code
 * issues against `agents` (register, link, heartbeat, delivery, hook stamp,
 * cursors, sweep) — do not update them when the live code changes.
 */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { newSessionId } from '../schemas';
import { migrate, schemaVersion } from './migrate';
import { MIGRATIONS } from './migrations';
import { openTestHubDb } from './open';
import { seedAgent, seedMessage } from './testSeed';

function v2Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, MIGRATIONS.slice(0, 2));
  return db;
}

const V2_AGENT_COLUMNS =
  'session_id, name, kind, pid, worktree, branch, head_sha, task, delivery, started_at, heartbeat_at, ended_at, ' +
  'harness, harness_pid, harness_version, waiter_pid, waiter_seen_at, waiter_asked_at, nudged_upto, stop_held_upto, hook_seen_at';

describe('v2 → v3', () => {
  it('keeps every row and leaves the new columns NULL', () => {
    const db = v2Db();
    expect(schemaVersion(db)).toBe(2);
    const a = seedAgent(db, { name: 'alpha' });
    const b = seedAgent(db, { name: 'beta', endedAt: 5_000 });
    db.prepare('UPDATE agents SET harness = ?, harness_pid = ?, nudged_upto = ? WHERE session_id = ?').run('claude-code', 77, 3, a);
    seedMessage(db, a, b, { kind: 'question' });
    const before = db.prepare(`SELECT ${V2_AGENT_COLUMNS} FROM agents ORDER BY rowid`).all();
    expect(migrate(db, MIGRATIONS.slice(0, 3))).toBe(3);
    expect(db.prepare(`SELECT ${V2_AGENT_COLUMNS} FROM agents ORDER BY rowid`).all()).toEqual(before);
    expect(db.prepare('SELECT turn_id, stop_held_turn FROM agents WHERE session_id = ?').get(a)).toEqual({
      turn_id: null,
      stop_held_turn: null,
    });
  });
});

describe('frozen v2 statements still succeed on a v3 DB', () => {
  const db = openTestHubDb();
  const live = seedAgent(db, { name: 'live' });
  const fresh = newSessionId();
  const now = 10_000;
  const fields = {
    name: 'fresh', kind: 'claude-code', task: 't', worktree: 'D:\\dev\\repo', branch: null, head: null, pid: 77, now,
    harness: 'claude-code', harnessPid: 900, harnessVersion: '2.1.352',
  };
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
    [
      'link harness',
      `UPDATE agents SET harness = :kind, harness_pid = :pid, harness_version = coalesce(:version, harness_version)
       WHERE session_id = :id AND ended_at IS NULL`,
      { kind: 'claude-code', pid: 901, version: '2.1.353', id: live },
    ],
    ['heartbeat', 'UPDATE agents SET heartbeat_at = :now, pid = :pid WHERE session_id = :id AND ended_at IS NULL', { now, pid: 78, id: live }],
    ['delivery', 'UPDATE agents SET delivery = :level WHERE session_id = :session', { level: 'turn-end', session: live }],
    [
      'hook stamp',
      `UPDATE agents SET hook_seen_at = :now
       WHERE session_id = :session AND (hook_seen_at IS NULL OR hook_seen_at <= :due)`,
      { session: live, now, due: now - 300_000 },
    ],
    [
      'cursor: advance',
      'UPDATE agents SET nudged_upto = :to WHERE session_id = :session AND coalesce(nudged_upto, 0) = :seen',
      { session: live, seen: 0, to: 5 },
    ],
    [
      'cursor: rewind',
      'UPDATE agents SET nudged_upto = min(nudged_upto, :to) WHERE session_id = :session AND nudged_upto IS NOT NULL',
      { session: live, to: 2 },
    ],
    ['sweep: end session', 'UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL', { id: live, now }],
  ];

  // In order: each statement builds on the rows the previous ones wrote.
  it.each(cases)('%s', (_label, sql, params) => {
    expect(Number(db.prepare(sql).run(params).changes)).toBeGreaterThan(0); // a no-op would prove nothing
  });
});

describe('003 constraints', () => {
  it.each([
    ['empty turn_id', 'UPDATE agents SET turn_id = ? WHERE session_id = ?', '', /agents_turn_id_ck/],
    ['oversized turn_id', 'UPDATE agents SET turn_id = ? WHERE session_id = ?', 'x'.repeat(129), /agents_turn_id_ck/],
    ['empty stop_held_turn', 'UPDATE agents SET stop_held_turn = ? WHERE session_id = ?', '', /agents_stop_held_turn_ck/],
  ])('rejects %s', (_label, sql, value, name) => {
    const db = openTestHubDb();
    expect(() => db.prepare(sql).run(value, seedAgent(db))).toThrow(name);
  });
});
