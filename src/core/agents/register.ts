/**
 * register: claim a name (the address other agents use) for this process's
 * session, or update the name/task of the session it already has.
 *
 * The name is explicit (`hub_register`, AGENT_HUB_NAME) or a default the hub
 * picks inside the transaction (`defaultName.ts`; `agents.name_auto = 1`).
 * A default-named session the sweep ended revives under its own name, or a
 * new default one if a live agent took it; an explicit one gets CONFLICT.
 *
 * Open questions addressed to an ENDED session that held the same explicit
 * name in the same project move to the new session (`inherit.ts`).
 *
 * Register and revive also write the harness link (`harness.ts`): one live
 * row per harness process. A NEW default-named session is not created while
 * another live server holds its harness process: that process already has
 * its session.
 */
import { HubError } from '../errors';
import { borrowsSession, type HubContext } from '../context';
import { withImmediateTx } from '../db/tx';
import { AgentKind, TaskSummary, newSessionId, type AgentName, type RegisterInput } from '../schemas';
import type { AgentRow } from '../db/rows';
import { formatAge } from '../format';
import { chooseDefaultName, defaultNameStem } from './defaultName';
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

/** The name a registration asks for. */
export type NameRequest =
  | { kind: 'explicit'; name: AgentName }
  /** A default name; `prefer` (a revive's own name) when no live agent holds it. */
  | { kind: 'auto'; prefer?: AgentName }
  /** A thread's own name and whether it was a default one; if a live agent took it meanwhile, a new default name. */
  | { kind: 'keep'; name: AgentName; auto: boolean };

export interface RegisterRequest {
  name: NameRequest;
  task: TaskSummary;
  kind?: AgentKind | undefined;
}

function nameTaken(holder: AgentRow, now: number): HubError {
  return new HubError(
    'CONFLICT',
    `The name "${holder.name}" belongs to a live ${holder.kind} session (task: "${holder.task}", seen ${formatAge(now - holder.heartbeat_at)} ago). Pick another name.`,
    { holder: holder.session_id },
  );
}

function harnessHeld(holder: AgentRow | null): HubError {
  return new HubError(
    'NOT_REGISTERED',
    `Another agent-hub server in this ${holder?.harness ?? 'harness'} process already holds its session${holder ? ` ("${holder.name}")` : ''}. Call ${TOOL.register} with a name to register this server as well.`,
    { why: 'harness-held' },
  );
}

/** Codex names the thread on every call; without that a subagent would become an agent of its own. */
function refuseUnknownThread(ctx: HubContext): void {
  const s = ctx.session;
  if (borrowsSession(s)) {
    throw new HubError('INVALID_INPUT', 'You are a subagent: on the hub you act as your main agent, under its name. Only the main agent can register or rename itself.', { why: 'subagent' });
  }
  if (s.threaded && !s.thread) {
    throw new HubError('NOT_REGISTERED', "Codex did not say which thread this call comes from, so the hub can't tell which agent you are. Nothing you can pass changes that: carry on without the hub, and tell the user.", { why: 'no-thread' });
  }
}

/** `hub_register`: an explicit name. */
export function registerAgent(ctx: HubContext, input: RegisterInput): RegisterResult {
  return registerSession(ctx, { name: { kind: 'explicit', name: input.name }, task: input.task, kind: input.kind });
}

export function registerSession(ctx: HubContext, input: RegisterRequest): RegisterResult {
  refuseUnknownThread(ctx);
  const db = ctx.db();
  sweepDeadSessions(ctx);
  const now = ctx.now();
  const git = ctx.git.context();
  const kind = input.kind ?? ctx.session.clientKind ?? AgentKind.parse('other');
  const fields = {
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
    // The process that holds the row from now on, so never kept from an earlier one.
    serverBuild: ctx.serverBuild,
    now,
  };
  // Reads the filesystem (the repo folder's real name): before the write lock.
  const stem = input.name.kind !== 'explicit' ? defaultNameStem(fields.project, ctx.cwd) : '';

  return withImmediateTx(db, () => {
    // A thread's session has the thread's id, so a resumed thread finds its own row.
    const known = ctx.session.id ?? ctx.session.thread?.root ?? null;
    const mine = known ? getAgent(db, known) : null;
    const req = input.name;
    const heldBy = (name: AgentName) => {
      const holder = findLiveByName(db, name);
      return holder && holder.session_id !== mine?.session_id ? holder : null;
    };
    let name: AgentName;
    let auto = req.kind === 'auto';
    if (req.kind === 'explicit') {
      const holder = heldBy(req.name);
      if (holder) throw nameTaken(holder, now);
      name = req.name;
    } else {
      const own = req.kind === 'keep' ? req.name : req.prefer;
      const free = own !== undefined && !heldBy(own);
      name = free ? own : chooseDefaultName(db, { stem, now, self: mine?.session_id ?? null, harness: ctx.session.harness });
      if (req.kind === 'keep') auto = free ? req.auto : true;
    }
    // After the last name refusal: this may end a gone server's session (a write).
    const take = takeHarnessPid(ctx, db, mine?.session_id ?? null, now);
    // A live holder means nothing was written yet, so this refusal may throw.
    if (take.heldBy && auto && !mine) throw harnessHeld(getAgent(db, take.heldBy));
    if (take.heldBy) ctx.log.warn('another live agent-hub server holds this harness process; this session stays unlinked until it exits', { holder: take.heldBy });

    let id = mine?.session_id;
    if (mine) {
      // Same session: rename / re-describe, revive if it ended, and hold it from this process on.
      db.prepare(
        `UPDATE agents SET name = :name, kind = :kind, task = :task, worktree = :worktree, branch = :branch,
           head_sha = :head, pid = :pid, heartbeat_at = :now, ended_at = NULL, harness = coalesce(:harness, harness),
           harness_pid = :harnessPid, harness_version = coalesce(:harnessVersion, harness_version), project = :project,
           name_auto = :nameAuto, server_build = :serverBuild
         WHERE session_id = :id`,
      ).run({ ...fields, name, nameAuto: auto ? 1 : 0, harnessPid: take.pid, id: mine.session_id });
    } else {
      id = ctx.session.thread?.root ?? newSessionId();
      db.prepare(
        `INSERT INTO agents (session_id, name, kind, pid, worktree, branch, head_sha, task, started_at, heartbeat_at,
           harness, harness_pid, harness_version, project, name_auto, server_build)
         VALUES (:id, :name, :kind, :pid, :worktree, :branch, :head, :task, :now, :now, :harness, :harnessPid, :harnessVersion, :project, :nameAuto, :serverBuild)`,
      ).run({ ...fields, name, nameAuto: auto ? 1 : 0, harnessPid: take.pid, id });
    }
    if (!id) throw new HubError('INTERNAL', 'register produced no session id');

    const inherited = inheritQuestions(ctx, { id, name, project: fields.project, explicit: !auto });
    ctx.session.id = id;
    ctx.session.linked = take.pid !== null;
    const agent = getAgent(db, id);
    if (!agent) throw new HubError('INTERNAL', 'registered session vanished');
    return { agent, renamed: mine !== null && mine.name !== name, inherited };
  });
}

/** The task recorded when a session joins before `register` was called. */
export const AUTO_TASK = TaskSummary.parse(`(no task given yet — call ${TOOL.register} to describe it)`);
