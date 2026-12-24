/**
 * Row schemas: how each table's columns decode into domain values. Queries
 * never cast `stmt.get() as Foo` — they `decodeRow(AgentRow, row, 'agents')`,
 * so a column holding something its type forbids fails loudly at the read,
 * not three calls later.
 */
import { z } from '../z';

import { HubError } from '../errors';
import {
  AgentKind,
  AgentName,
  BranchName,
  ClaimId,
  ClaimReason,
  ClaimTargetString,
  CloseReason,
  DeliveryLevel,
  EpochMs,
  GitSha,
  HarnessKind,
  HarnessVersion,
  MessageBody,
  MessageId,
  MessageKind,
  MessageSeq,
  NameSource,
  Pid,
  ProjectId,
  ServerBuild,
  SessionId,
  SessionTitle,
  SqliteBool,
  TaskSummary,
  ThreadId,
  summarizeIssues,
} from '../schemas';

export const AgentRow = z.object({
  session_id: SessionId,
  name: AgentName,
  kind: AgentKind,
  pid: Pid,
  worktree: z.string(),
  branch: BranchName.nullable(),
  head_sha: GitSha.nullable(),
  task: TaskSummary,
  delivery: DeliveryLevel,
  started_at: EpochMs,
  heartbeat_at: EpochMs,
  ended_at: EpochMs.nullable(),
  // 002: the harness link. Waiter columns and cursors are read where they are used.
  harness: HarnessKind.nullable(),
  harness_pid: Pid.nullable(),
  harness_version: HarnessVersion.nullable(),
  hook_seen_at: EpochMs.nullable(),
  // 004: the session's project (fixed at registration; NULL = no readable repo) and its name's kind.
  project: ProjectId.nullable(),
  /** true = a default name the hub chose; NULL and 0 are both an explicit name. */
  name_auto: SqliteBool.nullable(),
  // 005: the build of the MCP server that holds this session; NULL = unknown.
  server_build: ServerBuild.nullable(),
  // 006: the session's name in its harness, the one the hub last asked it to show, and who chose the hub name (agents/title.ts).
  title: SessionTitle.nullable(),
  title_set: SessionTitle.nullable(),
  /** NULL = the hub (a default name), or a row from before 006. */
  name_from: NameSource.nullable(),
});
export type AgentRow = z.output<typeof AgentRow>;

export const MessageRow = z.object({
  id: MessageId,
  thread_id: ThreadId,
  from_session: SessionId,
  to_session: SessionId,
  kind: MessageKind,
  about_key: ClaimTargetString.nullable(),
  about_claim_id: ClaimId.nullable(),
  body: MessageBody,
  sender_head: GitSha.nullable(),
  reply_to: MessageId.nullable(),
  created_at: EpochMs,
  wait_until: EpochMs.nullable(),
  read_at: EpochMs.nullable(),
  notified_at: EpochMs.nullable(),
  closed_at: EpochMs.nullable(),
  closed_reason: CloseReason.nullable(),
});
export type MessageRow = z.output<typeof MessageRow>;

/**
 * A message row with its position, for queries that feed delivery cursors:
 * `SELECT rowid AS seq, * FROM messages …` (`MESSAGE_WITH_SEQ_COLUMNS`).
 */
export const SeqMessageRow = MessageRow.extend({ seq: MessageSeq });
export type SeqMessageRow = z.output<typeof SeqMessageRow>;
export const MESSAGE_WITH_SEQ_COLUMNS = 'rowid AS seq, *';

export const ClaimRow = z.object({
  id: ClaimId,
  session_id: SessionId,
  // Decodes the stored canonical string back into the ClaimTarget object.
  target_key: ClaimTargetString,
  target_kind: z.enum(['file', 'dir', 'symbol', 'resource']),
  target_path: z.string().nullable(),
  reason: ClaimReason,
  created_at: EpochMs,
  expires_at: EpochMs,
  released_at: EpochMs.nullable(),
  // 004: the holder's project for file/dir/symbol claims; NULL for resource claims (machine-wide) and legacy rows.
  project: ProjectId.nullable(),
});
export type ClaimRow = z.output<typeof ClaimRow>;

/** Decode one row; a mismatch is corruption or a schema/code skew → INTERNAL. */
export function decodeRow<S extends z.AnySchema>(schema: S, row: unknown, table: string): z.output<S> {
  const result = schema.safeParse(row);
  if (result.success) return result.data;
  throw new HubError('INTERNAL', `A row in "${table}" does not match its schema:\n${result.error.message}`, {
    table,
    issues: summarizeIssues(result.error),
  });
}

export function decodeRows<S extends z.AnySchema>(schema: S, rows: unknown[], table: string): z.output<S>[] {
  return rows.map((row) => decodeRow(schema, row, table));
}
