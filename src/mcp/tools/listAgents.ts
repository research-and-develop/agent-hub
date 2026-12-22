import { listAgents as listLive, type AgentView } from '../../core/agents/list';
import { ListAgentsInput } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { defineTool } from '../defineTool';

/** What an agent needs of a same-project peer; flags only when set, so 30 agents stay readable. */
function compact(a: AgentView) {
  return {
    name: a.name,
    kind: a.kind,
    task: a.task,
    branch: a.branch,
    delivery: a.delivery,
    lastSeen: a.lastSeen,
    claims: a.claims,
    ...(a.you ? { you: true } : {}),
    ...(a.hooksNeverRan ? { hooksNeverRan: true } : {}),
  };
}

export const listAgents = defineTool({
  name: TOOL.listAgents,
  title: 'List live agents',
  description:
    "Who is working on this machine right now: this project's agents with harness, task, branch and claims, then every other project's agents one line each. Message any of them by name.",
  input: ListAgentsInput,
  run: (args, ctx) => {
    const listing = listLive(ctx, args.scope ?? 'all');
    return { ...listing, agents: listing.agents.map(compact) };
  },
});
