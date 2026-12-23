/**
 * The live sessions whose MCP server is not the installed build. A server
 * keeps the code it started with, so after a rebuild its session needs a
 * restart to get the new one (hooks don't: each call runs the file on disk).
 */
import type { HubContext } from '../context';
import { projectDisplayName } from '../project';
import type { AgentName, ServerBuild } from '../schemas';
import { sweepDeadSessions } from './liveness';
import { listLiveAgents } from './queries';

export interface OtherBuildSession {
  name: AgentName;
  /** Its project's display name; null outside a repo. */
  project: string | null;
  /** Null: it started before the hub recorded builds. */
  build: ServerBuild | null;
}

export function sessionsOnOtherBuild(ctx: HubContext, installed: ServerBuild): OtherBuildSession[] {
  sweepDeadSessions(ctx);
  return listLiveAgents(ctx.db())
    .filter((a) => a.server_build !== installed)
    .map((a) => ({ name: a.name, project: a.project === null ? null : projectDisplayName(a.project), build: a.server_build }));
}
