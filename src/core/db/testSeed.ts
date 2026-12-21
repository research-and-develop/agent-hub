/**
 * Seed helpers for DB tests (the `withTestTx` seed helpers of this repo).
 * Values go in through the same schemas the app uses, so a seed can never
 * write a row the code itself could not. `project` (migration 004) is written
 * only when given, so the seeds also run on older schemas in migration tests.
 */
import type { DatabaseSync } from 'node:sqlite';

import {
  AgentKind,
  AgentName,
  ClaimReason,
  ClaimTargetString,
  EpochMs,
  MessageBody,
  MessageKind,
  MessageSeq,
  Pid,
  ProjectId,
  TaskSummary,
  newClaimId,
  newMessageId,
  newSessionId,
  type ClaimId,
  type MessageId,
  type SessionId,
} from '../schemas';

export function seedAgent(
  db: DatabaseSync,
  over: { name?: string; kind?: string; task?: string; at?: number; endedAt?: number | null; project?: string | null } = {},
): SessionId {
  const id = newSessionId();
  const at = EpochMs.parse(over.at ?? 1_000);
  const withProject = over.project !== undefined;
  db.prepare(
    `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at, ended_at${withProject ? ', project' : ''})
     VALUES (:id, :name, :kind, :pid, :worktree, NULL, NULL, :task, :at, :at, :ended${withProject ? ', :project' : ''})`,
  ).run({
    ...(withProject ? { project: over.project === null ? null : ProjectId.parse(over.project) } : {}),
    id,
    name: AgentName.parse(over.name ?? `agent-${id.slice(0, 8)}`),
    kind: AgentKind.parse(over.kind ?? 'claude-code'),
    pid: Pid.parse(4242),
    worktree: 'D:\\dev\\repo',
    task: TaskSummary.parse(over.task ?? 'testing'),
    at,
    ended: over.endedAt === undefined || over.endedAt === null ? null : EpochMs.parse(over.endedAt),
  });
  return id;
}

export function seedClaim(
  db: DatabaseSync,
  sessionId: SessionId,
  over: { target?: string; at?: number; expiresAt?: number; releasedAt?: number | null; project?: string | null } = {},
): ClaimId {
  const id = newClaimId();
  const target = ClaimTargetString.parse(over.target ?? 'src/a.ts');
  const at = EpochMs.parse(over.at ?? 1_000);
  const withProject = over.project !== undefined;
  db.prepare(
    `INSERT INTO claims (id, session_id, target_key, target_kind, target_path, reason, created_at, expires_at, released_at${withProject ? ', project' : ''})
     VALUES (:id, :session, :key, :kind, :path, :reason, :at, :expires, :released${withProject ? ', :project' : ''})`,
  ).run({
    ...(withProject ? { project: over.project === null ? null : ProjectId.parse(over.project) } : {}),
    id,
    session: sessionId,
    key: ClaimTargetString.encode(target),
    kind: target.kind,
    path: target.kind === 'resource' ? null : target.path,
    reason: ClaimReason.parse('seeded for a test'),
    at,
    expires: EpochMs.parse(over.expiresAt ?? at + 60_000),
    released: over.releasedAt === undefined || over.releasedAt === null ? null : EpochMs.parse(over.releasedAt),
  });
  return id;
}

/** A message from one seeded agent to another; returns its id and position. */
export function seedMessage(
  db: DatabaseSync,
  from: SessionId,
  to: SessionId,
  over: { kind?: string; body?: string; at?: number } = {},
): { id: MessageId; seq: MessageSeq } {
  const id = newMessageId();
  const kind = MessageKind.parse(over.kind ?? 'notice');
  const at = EpochMs.parse(over.at ?? 1_000);
  const result = db
    .prepare(
      `INSERT INTO messages (id, thread_id, from_session, to_session, kind, body, created_at, wait_until)
       VALUES (:id, :id, :from, :to, :kind, :body, :at, :wait)`,
    )
    .run({ id, from, to, kind, body: MessageBody.parse(over.body ?? 'seeded message'), at, wait: kind === 'question' ? at + 900_000 : null });
  return { id, seq: MessageSeq.parse(Number(result.lastInsertRowid)) };
}
