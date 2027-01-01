/**
 * The caller's own session, for every operation that acts AS an agent
 * (send, claim, inbox, …).
 *
 * - Registered and live → that row.
 * - Registered but ended by someone's sweep (laptop sleep stalled the
 *   heartbeat) → revived under the same name and task (if a live agent took
 *   the name meanwhile, `agents/names.ts` says what happens). Its claims
 *   stayed released: another agent may have taken them meanwhile.
 * - A thread's session (Codex, OpenCode's plugin; `enterThread`): the row has the thread's id. The
 *   thread's own process takes it over from whichever process holds it, dead or
 *   alive, keeping its name and task; a subagent's process only borrows it while
 *   it looks live.
 * - Not registered → join by `ctx.autoRegister` (AGENT_HUB_NAME, or a default
 *   name in the MCP server), otherwise NOT_REGISTERED telling the agent what
 *   to do.
 */
import { threadedHarness } from './agents/clientKind';
import { linkHarness } from './agents/harness';
import { registerSession, type RegisterResult } from './agents/register';
import { AUTO_TASK } from './agents/task';
import { looksLive } from './agents/liveness';
import { getAgent } from './agents/queries';
import { borrowsSession, type HubContext } from './context';
import type { AgentRow } from './db/rows';
import { HubError } from './errors';
import type { SessionId } from './schemas';
import { TOOL } from './toolNames';

export function requireSession(ctx: HubContext): AgentRow {
  if (borrowsSession(ctx.session)) return mainAgent(ctx);
  const id = ctx.session.id ?? ctx.session.thread?.root;
  if (id) {
    const row = getAgent(ctx.db(), id);
    if (row && row.ended_at === null && (!ctx.session.threaded || row.pid === ctx.pid)) return row;
    if (row && ctx.session.threaded) return takeOver(ctx, row);
    if (row) {
      ctx.log.warn('own session was ended by a sweep; reviving it', { name: row.name });
      return registerSession(ctx, { name: { kind: 'own', ifTaken: 'refuse' }, task: row.task, kind: row.kind }).agent;
    }
    ctx.session.id = null;
  }
  const joined = join(ctx);
  if (joined) return joined.agent;
  throw new HubError(
    'NOT_REGISTERED',
    `Call ${TOOL.register} first, with your name (your session name, e.g. "public-api") and a one-line task.`,
  );
}

/** The session a subagent acts as: its root thread's, while that looks live by the sweep's own rule. */
function mainAgent(ctx: HubContext): AgentRow {
  const root = ctx.session.thread?.root;
  const row = root ? getAgent(ctx.db(), root) : null;
  if (row && looksLive(row, ctx.now(), ctx.isPidAlive)) return row;
  throw new HubError(
    'NOT_REGISTERED',
    `You are a subagent, and on the hub you act as your main agent, which isn't registered. It joins with its own next hub call (any hub tool); until then hub tools that need a session don't work here.`,
    { why: 'no-main-agent' },
  );
}

/** This thread's row, held by an older process of the same thread (or ended): this process holds it from now on. */
function takeOver(ctx: HubContext, row: AgentRow): AgentRow {
  ctx.log.info('taking over the session of this thread', { name: row.name, from: row.pid, ended: row.ended_at !== null });
  return registerSession(ctx, { name: { kind: 'own', ifTaken: 'default' }, task: row.task, kind: row.kind }).agent;
}

/** The thread a call comes from, and the root thread of its session: the same one, unless a subagent calls. */
export interface CallerThread {
  thread: SessionId;
  root: SessionId;
}

/**
 * Before a tool runs, for a harness that names the calling thread: learn whose
 * process this is, and let the thread's own process join or take its session
 * over, so other agents see it from its first call. Failing to join is logged
 * only: a tool that needs the session tries again and reports it. One process
 * serves one thread; a call from another one is refused, never mixed in.
 */
export function enterThread(ctx: HubContext, caller: CallerThread | null): void {
  const s = ctx.session;
  if (!s.threaded) return;
  if (caller && s.thread && s.thread.id !== caller.thread) {
    throw new HubError('INVALID_INPUT', `This agent-hub server already serves another thread. Restart ${threadedHarness(s.clientKind)}, so that this thread gets a server of its own.`, { why: 'other-thread' });
  }
  if (caller && !s.thread) {
    s.thread = { id: caller.thread, root: caller.root };
    if (borrowsSession(s)) s.id = caller.root;
  }
  if (!s.thread || borrowsSession(s)) return;
  try {
    requireSession(ctx);
  } catch (e) {
    ctx.log.debug('this thread did not join; a tool that needs its session tries again', { error: e instanceof Error ? e.message : String(e) });
  }
}

/** Join without `hub_register`, by the context's policy; null when it says not to. */
function join(ctx: HubContext): RegisterResult | null {
  const a = ctx.autoRegister;
  if (a.mode === 'off') return null;
  const name = a.mode === 'named' ? ({ kind: 'env', name: a.name } as const) : ({ kind: 'default' } as const);
  return registerSession(ctx, { name, task: AUTO_TASK });
}

/**
 * Once the MCP client is known (`initialized`): the session joins now (by
 * AGENT_HUB_NAME or a default name), not on the first tool call, so hooks
 * find it from the first prompt; a session registered before the handshake
 * gets its harness link. Any failure (name taken, another server holds this
 * harness process) is logged and the server stays up unregistered: the first
 * tool call tries again and reports it, as the lazy path does.
 */
export function startSession(ctx: HubContext): void {
  try {
    if (ctx.session.id) linkHarness(ctx);
    else join(ctx);
  } catch (e) {
    ctx.log.warn('could not register at start; staying unregistered until a tool call', {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}
