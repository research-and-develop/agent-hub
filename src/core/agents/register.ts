/**
 * register: claim a name (the address other agents use) for this process's
 * session, or update the name/task of the session it already has.
 *
 * Open questions addressed to an ENDED session that held the same name move
 * to the new session — an agent restarted under its name still gets asked.
 * Notices do not follow; they were FYIs to a session that is gone. The moved
 * questions rewind the caller's delivery cursors, so hooks show them again.
 *
 * Register and revive also write the harness link (`harness.ts`): one live
 * row per harness process.
 */
import { z } from 'zod';

import { HubError } from '../errors';
import type { HubContext } from '../context';
import { withImmediateTx } from '../db/tx';
import { AgentKind, MessageSeq, TaskSummary, newSessionId, type AgentName, type RegisterInput, type SessionId } from '../schemas';
import { decodeRows, type AgentRow } from '../db/rows';
import { formatAge } from '../format';
import { rewindCursors, seqBefore } from '../messages/cursors';
import { takeHarnessPid } from './harness';
import { sweepDeadSessions } from './liveness';
import { findLiveByName, getAgent } from './queries';
import { TOOL } from '../toolNames';

export interface RegisterResult {
  agent: AgentRow;
  renamed: boolean;
  /** Questions that followed the name from an ended session. */
  inherited: number;
}

function nameTaken(holder: AgentRow, now: number): HubError {
  return new HubError(
    'CONFLICT',
    `The name "${holder.name}" belongs to a live ${holder.kind} session (task: "${holder.task}", seen ${formatAge(now - holder.heartbeat_at)} ago). Pick another name.`,
    { holder: holder.session_id },
  );
}

export function registerAgent(ctx: HubContext, input: RegisterInput): RegisterResult {
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const git = ctx.git.context();
  const kind = input.kind ?? ctx.session.clientKind ?? AgentKind.parse('other');
  const fields = {
    name: input.name,
    kind,
    task: input.task,
    worktree: git?.worktree ?? ctx.cwd,
    branch: git?.branch ?? null,
    head: git?.head ?? null,
    pid: ctx.pid,
    harness: ctx.session.harness?.kind ?? null,
    harnessVersion: ctx.session.harness?.version ?? null,
    // Fixed at registration: claims copy it from this row, not from a later cwd.
    project: ctx.project(),
    now,
  };

  return withImmediateTx(db, () => {
    const holder = findLiveByName(db, input.name);
    const mine = ctx.session.id ? getAgent(db, ctx.session.id) : null;
    if (holder && holder.session_id !== mine?.session_id) throw nameTaken(holder, now);
    // After the last refusal: this may end a gone server's session (a write).
    const take = takeHarnessPid(ctx, db, mine?.session_id ?? null, now);
    if (take.heldBy) ctx.log.warn('another live agent-hub server holds this harness process; this session stays unlinked until it exits', { holder: take.heldBy });

    let id = mine?.session_id;
    if (mine) {
      // Same process: rename / re-describe, and revive if a sweep ended it.
      db.prepare(
        `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
           head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL, harness = coalesce(:harness, harness),
           harness_pid = :harnessPid, harness_version = coalesce(:harnessVersion, harness_version), project = :project
         WHERE session_id = :id`,
      ).run({ ...fields, harnessPid: take.pid, id: mine.session_id });
    } else {
      id = newSessionId();
      db.prepare(
        `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at,
           harness, harness_pid, harness_version, project)
         VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now, :harness, :harnessPid, :harnessVersion, :project)`,
      ).run({ ...fields, harnessPid: take.pid, id });
    }
    if (!id) throw new HubError('INTERNAL', 'register produced no session id');

    const inherited = inheritQuestions(ctx, id, input.name);
    ctx.session.id = id;
    ctx.session.linked = take.pid !== null;
    const agent = getAgent(db, id);
    if (!agent) throw new HubError('INTERNAL', 'registered session vanished');
    return { agent, renamed: mine !== null && mine.name !== input.name, inherited };
  });
}

const Moved = z.object({ seq: MessageSeq });

/** Inside register's transaction: move open questions from ended holders of the name; rewind the cursors. */
function inheritQuestions(ctx: HubContext, id: SessionId, name: AgentName): number {
  const db = ctx.db();
  const moved = decodeRows(
    Moved,
    db
      .prepare(
        `UPDATE messages SET to_session = :id
         WHERE to_session IN (SELECT session_id FROM agents WHERE name = :name AND ended_at IS NOT NULL)
           AND from_session <> :id AND kind = 'question' AND closed_at IS NULL AND read_at IS NULL
           AND (wait_until IS NULL OR wait_until > :now)
         RETURNING rowid AS seq`,
      )
      .all({ id, name, now: ctx.now() }),
    'messages',
  );
  if (moved.length === 0) return 0;
  const lowest = MessageSeq.parse(Math.min(...moved.map((m) => m.seq)));
  rewindCursors(db, id, seqBefore(lowest));
  return moved.length;
}

/** The task recorded when AGENT_HUB_NAME auto-registers before `register` was called. */
export const AUTO_TASK = TaskSummary.parse(`(no task given yet — call ${TOOL.register} to describe it)`);

export function autoRegister(ctx: HubContext, name: AgentName): RegisterResult {
  return registerAgent(ctx, { name, task: AUTO_TASK });
}
