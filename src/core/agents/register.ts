/**
 * register: claim a name (the address other agents use) for this process's
 * session, or update the name/task of the session it already has.
 *
 * Open questions addressed to an ENDED session that held the same explicit
 * name in the same project move to the new session (`inherit.ts`).
 *
 * Register and revive also write the harness link (`harness.ts`): one live
 * row per harness process.
 */
import { HubError } from '../errors';
import type { HubContext } from '../context';
import { withImmediateTx } from '../db/tx';
import { AgentKind, TaskSummary, newSessionId, type AgentName, type RegisterInput } from '../schemas';
import type { AgentRow } from '../db/rows';
import { formatAge } from '../format';
import { takeHarnessPid } from './harness';
import { inheritQuestions } from './inherit';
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

    const inherited = inheritQuestions(ctx, { id, name: input.name, project: fields.project, explicit: true });
    ctx.session.id = id;
    ctx.session.linked = take.pid !== null;
    const agent = getAgent(db, id);
    if (!agent) throw new HubError('INTERNAL', 'registered session vanished');
    return { agent, renamed: mine !== null && mine.name !== input.name, inherited };
  });
}

/** The task recorded when AGENT_HUB_NAME auto-registers before `register` was called. */
export const AUTO_TASK = TaskSummary.parse(`(no task given yet — call ${TOOL.register} to describe it)`);

export function autoRegister(ctx: HubContext, name: AgentName): RegisterResult {
  return registerAgent(ctx, { name, task: AUTO_TASK });
}
