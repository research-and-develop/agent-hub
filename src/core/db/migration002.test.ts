/**
 * Migration 002 must not break a v1 MCP server that is still running: its
 * connection opened before the upgrade, so it is never refused and keeps
 * issuing v1 statements against the v2 schema. The statements below are
 * FROZEN copies of what the v1 code issues (register, heartbeat, sweep,
 * claims, messages) — do not update them when the live code changes.
 */
import { DatabaseSync } from 'node:sqlite';

import { describe, expect, it } from 'vitest';

import { newClaimId, newMessageId, newSessionId } from '../schemas';
import { migrate, schemaVersion } from './migrate';
import { MIGRATIONS } from './migrations';
import { openTestHubDb } from './open';
import { seedAgent, seedClaim, seedMessage } from './testSeed';

function v1Db(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, [MIGRATIONS[0]!]);
  return db;
}

const V1_COLUMNS = {
  agents: 'session_id, name, kind, pid, worktree, branch, head_sha, task, delivery, started_at, heartbeat_at, ended_at',
  claims: 'id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at, released_at',
  messages:
    'id, thread_id, from_session, to_session, kind, about_key, about_claim_id, body, sender_head, reply_to, created_at, wait_until, read_at, notified_at, closed_at, closed_reason',
};
const snapshot = (db: DatabaseSync) =>
  Object.fromEntries(
    Object.entries(V1_COLUMNS).map(([table, cols]) => [table, db.prepare(`SELECT ${cols} FROM ${table} ORDER BY rowid`).all()]),
  );

describe('v1 → v2', () => {
  it('keeps every row and leaves the new columns NULL', () => {
    const db = v1Db();
    expect(schemaVersion(db)).toBe(1);
    const a = seedAgent(db, { name: 'alpha' });
    const b = seedAgent(db, { name: 'beta', endedAt: 5_000 });
    seedClaim(db, a);
    seedMessage(db, a, b, { kind: 'question' });
    const before = snapshot(db);
    expect(migrate(db, MIGRATIONS.slice(0, 2))).toBe(2);
    expect(snapshot(db)).toEqual(before);
    const added = db
      .prepare(
        `SELECT harness, harness_pid, harness_version, waiter_pid, waiter_seen_at, waiter_asked_at,
                nudged_upto, stop_held_upto, hook_seen_at FROM agents WHERE session_id = ?`,
      )
      .get(a);
    expect(Object.values(added ?? {}).every((v) => v === null)).toBe(true);
  });
});

describe('frozen v1 statements still succeed on a v2 DB', () => {
  const db = openTestHubDb();
  const live = seedAgent(db, { name: 'live' });
  const gone = seedAgent(db, { name: 'gone', endedAt: 2_000 });
  const fresh = newSessionId();
  const claimId = newClaimId();
  const msgId = newMessageId();
  const other = seedMessage(db, live, gone, { kind: 'question' }).id;
  seedClaim(db, live, { target: 'src/b.ts' }); // still open when the sweep runs
  const now = 10_000;
  const agentFields = { name: 'fresh', kind: 'codex', task: 't', worktree: 'D:\\dev\\repo', branch: null, head: null, pid: 77, now };
  const cases: [string, string, Record<string, unknown>][] = [
    [
      'register: insert',
      `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at)
       VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now)`,
      { ...agentFields, id: fresh },
    ],
    [
      'register: rename / revive',
      `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
         head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL
       WHERE session_id = :id`,
      { ...agentFields, name: 'fresh2', id: fresh },
    ],
    ['heartbeat', 'UPDATE agents SET heartbeat_at = :now, pid = :pid WHERE session_id = :id AND ended_at IS NULL', { now, pid: 78, id: live }],
    [
      'claim: insert',
      `INSERT INTO claims (id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at)
       VALUES (:id, :me, :key, :kind, :path, :reason, :now, :expires)`,
      { id: claimId, me: live, key: 'src/a.ts', kind: 'file', path: 'src/a.ts', reason: 'r', now, expires: now + 60_000 },
    ],
    [
      'claim: renew',
      `UPDATE claims SET reason = :reason, expires_at = :expires
       WHERE session_id = :me AND target_key = :key AND released_at IS NULL`,
      { me: live, key: 'src/a.ts', reason: 'r2', expires: now + 120_000 },
    ],
    [
      'claim: release lapsed',
      `UPDATE claims SET released_at = :now
       WHERE session_id = :me AND target_key = :key AND released_at IS NULL AND expires_at <= :now`,
      { me: live, key: 'src/a.ts', now: now + 120_000 },
    ],
    [
      'message: insert',
      `INSERT INTO messages (id, thread_id, from_session, to_session, kind, about_key, about_claim_id, body, sender_head, reply_to, created_at, wait_until)
       VALUES (:id, :thread, :from, :to, :kind, :about, :claim, :body, :head, :replyTo, :now, :waitUntil)`,
      { id: msgId, thread: msgId, from: live, to: gone, kind: 'question', about: 'src/a.ts', claim: null, body: 'b', head: null, replyTo: null, now, waitUntil: now + 900_000 },
    ],
    [
      'register: inherit questions',
      `UPDATE messages SET to_session = :id
       WHERE to_session IN (SELECT session_id FROM agents WHERE name = :name AND ended_at IS NOT NULL)
         AND from_session <> :id AND kind = 'question' AND closed_at IS NULL AND read_at IS NULL
         AND (wait_until IS NULL OR wait_until > :now)`,
      { id: fresh, name: 'gone', now },
    ],
    [
      'message: supersede',
      `UPDATE messages SET closed_at = :now, closed_reason = 'superseded'
       WHERE from_session = :me AND to_session = :to AND about_key = :key AND closed_at IS NULL AND read_at IS NULL`,
      { now, me: live, to: fresh, key: 'src/a.ts' },
    ],
    ['message: read', 'UPDATE messages SET read_at = ? WHERE to_session = ? AND read_at IS NULL AND id IN (?)', { 1: now, 2: fresh, 3: msgId }],
    ['message: notified', 'UPDATE messages SET notified_at = ? WHERE id = ? AND notified_at IS NULL', { 1: now, 2: msgId }],
    [
      'message: answered',
      "UPDATE messages SET closed_at = :now, closed_reason = 'answered', read_at = coalesce(read_at, :now) WHERE id = :id",
      { now, id: msgId },
    ],
    ['message: withdrawn', "UPDATE messages SET closed_at = :now, closed_reason = 'withdrawn' WHERE id = :id AND closed_at IS NULL", { now, id: other }],
    ['sweep: end session', 'UPDATE agents SET ended_at = max(:now, started_at) WHERE session_id = :id AND ended_at IS NULL', { id: live, now }],
    ['sweep: release claims', 'UPDATE claims SET released_at = :now WHERE session_id = :id AND released_at IS NULL', { id: live, now }],
  ];

  // In order: each statement builds on the rows the previous ones wrote.
  it.each(cases)('%s', (_label, sql, params) => {
    const stmt = db.prepare(sql);
    const positional = Object.keys(params).every((k) => /^\d+$/.test(k));
    const result = positional ? stmt.run(...Object.values(params as Record<string, string | number | null>)) : stmt.run(params as Record<string, string | number | null>);
    expect(Number(result.changes)).toBeGreaterThan(0); // a no-op would prove nothing
  });
});

describe('002 constraints', () => {
  const link = (db: DatabaseSync, id: string, harness: string | null, pid: number | null) =>
    db.prepare('UPDATE agents SET harness = ?, harness_pid = ? WHERE session_id = ?').run(harness, pid, id);

  it('one live session per harness process; ended rows and v1 rows never collide', () => {
    const db = openTestHubDb();
    const [a, b, c, d] = [seedAgent(db), seedAgent(db), seedAgent(db, { endedAt: 3_000 }), seedAgent(db)];
    link(db, a, 'claude-code', 100);
    expect(() => link(db, b, 'claude-code', 100)).toThrow(/agents\.harness, agents\.harness_pid/);
    link(db, c, 'claude-code', 100); // ended
    link(db, b, 'codex', 100); // another harness
    link(db, d, 'claude-code', null); // unlinked
    expect(() => link(db, seedAgent(db), 'claude-code', null)).not.toThrow();
  });

  it.each([
    ['harness outside the harness list', 'UPDATE agents SET harness = ? WHERE session_id = ?', 'other', /agents_harness_ck/],
    ['harness_pid not positive', 'UPDATE agents SET harness_pid = ? WHERE session_id = ?', 0, /agents_harness_pid_ck/],
    ['waiter_pid not positive', 'UPDATE agents SET waiter_pid = ? WHERE session_id = ?', -1, /agents_waiter_pid_ck/],
    ['negative cursor', 'UPDATE agents SET nudged_upto = ? WHERE session_id = ?', -1, /agents_nudged_upto_ck/],
    ['negative stop cursor', 'UPDATE agents SET stop_held_upto = ? WHERE session_id = ?', -1, /agents_stop_held_upto_ck/],
  ])('rejects %s', (_label, sql, value, name) => {
    const db = openTestHubDb();
    expect(() => db.prepare(sql).run(value, seedAgent(db))).toThrow(name);
  });
});
