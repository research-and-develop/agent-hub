/**
 * The caller's own session, for every operation that acts AS an agent
 * (send, claim, inbox, …).
 *
 * - Registered and live → that row.
 * - Registered but ended by someone's sweep (laptop sleep stalled the
 *   heartbeat) → revived under the same name and task. Its claims stayed
 *   released: another agent may have taken them meanwhile.
 * - Not registered → auto-register when AGENT_HUB_NAME is set, otherwise
 *   NOT_REGISTERED telling the agent what to do.
 */
import { linkHarness } from './agents/harness';
import { autoRegister, registerAgent } from './agents/register';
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
      return registerAgent(ctx, { name: row.name, task: row.task, kind: row.kind }).agent;
    }
    ctx.session.id = null;
  }
  if (ctx.autoName) return autoRegister(ctx, ctx.autoName).agent;
  throw new HubError(
    'NOT_REGISTERED',
    `Call ${TOOL.register} first, with your name (your session name, e.g. "public-api") and a one-line task.`,
  );
}

/**
 * Once the MCP client is known (`initialized`): AGENT_HUB_NAME registers now,
 * not on the first tool call, so hooks find the session from the first
 * prompt; a session registered before the handshake gets its harness link.
 * Any failure (name taken, not a git repo) is logged and the server stays up
 * unregistered: the first tool call reports it, as the lazy path does.
 */
export function startSession(ctx: HubContext): void {
  try {
    if (ctx.session.id) linkHarness(ctx);
    else if (ctx.autoName) autoRegister(ctx, ctx.autoName);
  } catch (e) {
    ctx.log.warn('could not register at start; staying unregistered until a tool call', {
      error: e instanceof Error ? e.message : String(e),
    });
  }
}
