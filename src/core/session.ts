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
import { autoRegister, registerAgent } from './agents/register';
import { getAgent } from './agents/queries';
import type { HubContext } from './context';
import type { AgentRow } from './db/rows';
import { HubError } from './errors';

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
    'Call the agent-hub "register" tool first, with your name (your session name, e.g. "public-api") and a one-line task.',
  );
}
