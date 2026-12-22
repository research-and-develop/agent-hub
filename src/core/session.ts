/**
 * The caller's own session, for every operation that acts AS an agent
 * (send, claim, inbox, …).
 *
 * - Registered and live → that row.
 * - Registered but ended by someone's sweep (laptop sleep stalled the
 *   heartbeat) → revived under the same name and task (a default name may
 *   change if a live agent took it meanwhile). Its claims stayed released:
 *   another agent may have taken them meanwhile.
 * - Not registered → join by `ctx.autoRegister` (AGENT_HUB_NAME, or a default
 *   name in the MCP server), otherwise NOT_REGISTERED telling the agent what
 *   to do.
 */
import { linkHarness } from './agents/harness';
import { AUTO_TASK, registerSession, type RegisterResult } from './agents/register';
import { getAgent } from './agents/queries';
import type { HubContext } from './context';
import type { AgentRow } from './db/rows';
import { HubError } from './errors';
import { TOOL } from './toolNames';

export function requireSession(ctx: HubContext): AgentRow {
  const id = ctx.session.id;
  if (id) {
    const row = getAgent(ctx.db(), id);
    if (row && row.ended_at === null) return row;
    if (row) {
      ctx.log.warn('own session was ended by a sweep; reviving it', { name: row.name });
      const name = row.name_auto ? ({ kind: 'auto', prefer: row.name } as const) : ({ kind: 'explicit', name: row.name } as const);
      return registerSession(ctx, { name, task: row.task, kind: row.kind }).agent;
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

/** Join without `hub_register`, by the context's policy; null when it says not to. */
function join(ctx: HubContext): RegisterResult | null {
  const a = ctx.autoRegister;
  if (a.mode === 'off') return null;
  const name = a.mode === 'named' ? ({ kind: 'explicit', name: a.name } as const) : ({ kind: 'auto' } as const);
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
