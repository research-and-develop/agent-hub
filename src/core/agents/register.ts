/**
 * register: claim a name (the address other agents use) for this process's
 * session, or update the name/task of the session it already has.
 *
 * Open questions addressed to an ENDED session that held the same name move
 * to the new session — an agent restarted under its name still gets asked.
 * Notices do not follow; they were FYIs to a session that is gone.
 */
import { HubError } from '../errors';
import type { HubContext } from '../context';
import { withImmediateTx } from '../db/tx';
import { AgentKind, TaskSummary, newSessionId, type AgentName, type RegisterInput } from '../schemas';
import type { AgentRow } from '../db/rows';
import { formatAge } from '../format';
import { sweepDeadSessions } from './liveness';
import { findLiveByName, getAgent } from './queries';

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
    now,
  };

  return withImmediateTx(db, () => {
    const holder = findLiveByName(db, input.name);
    const mine = ctx.session.id ? getAgent(db, ctx.session.id) : null;
    if (holder && holder.session_id !== mine?.session_id) throw nameTaken(holder, now);

    let id = mine?.session_id;
    if (mine) {
      // Same process: rename / re-describe, and revive if a sweep ended it.
      db.prepare(
        `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
           head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL
         WHERE session_id = :id`,
      ).run({ ...fields, id: mine.session_id });
    } else {
      id = newSessionId();
      db.prepare(
        `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at)
         VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now)`,
      ).run({ ...fields, id });
    }
    if (!id) throw new HubError('INTERNAL', 'register produced no session id');

    const inherited = db
      .prepare(
        `UPDATE messages SET to_session = :id
         WHERE to_session IN (SELECT session_id FROM agents WHERE name = :name AND ended_at IS NOT NULL)
           AND from_session <> :id AND kind = 'question' AND closed_at IS NULL AND read_at IS NULL
           AND (wait_until IS NULL OR wait_until > :now)`,
      )
      .run({ id, name: input.name, now }).changes;

    ctx.session.id = id;
    const agent = getAgent(db, id);
    if (!agent) throw new HubError('INTERNAL', 'registered session vanished');
    return { agent, renamed: mine !== null && mine.name !== input.name, inherited: Number(inherited) };
  });
}

/** The task recorded when AGENT_HUB_NAME auto-registers before `register` was called. */
export const AUTO_TASK = TaskSummary.parse('(no task given yet — call register to describe it)');

export function autoRegister(ctx: HubContext, name: AgentName): RegisterResult {
  return registerAgent(ctx, { name, task: AUTO_TASK });
}
