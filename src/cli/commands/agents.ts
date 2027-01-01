import { listAgents } from '../../core/agents/list';
import { ListScope, parseOrThrow } from '../../core/schemas';
import type { CliCommand } from '../command';

/** What to do about a session whose hooks never ran, by its kind (core flags only these). */
const HOOKS_HINT: Partial<Record<string, string>> = {
  'claude-code': 'hooks never ran for this session: are the agent-hub hooks installed? (hub install claude)',
  codex: 'hooks never ran for this session: are they installed (hub install codex) and approved in Codex? hub status says which wait.',
};

export const agents: CliCommand = {
  name: 'agents',
  summary: "List live agents: this project's in full (harness, task, branch, claims), then other projects' one line each. --scope project for this project only.",
  options: { json: { type: 'boolean', default: false }, scope: { type: 'string', default: 'all' } },
  run({ values }, ctx, io) {
    const listing = listAgents(ctx, parseOrThrow(ListScope, values.scope, '--scope'));
    if (values.json) {
      io.out(JSON.stringify(listing));
      return 0;
    }
    const others = listing.otherProjects ?? [];
    if (listing.agents.length === 0 && others.length === 0) {
      io.out('No live agents.');
      return 0;
    }
    if (listing.project !== null) io.out(`${listing.project} (this project):${listing.agents.length === 0 ? ' no live agents' : ''}`);
    for (const a of listing.agents) {
      const hook = a.lastHook ? `, last hook ${a.lastHook}` : '';
      io.out(`  ${a.name}  [${a.kind}${a.branch ? ` @ ${a.branch}` : ''}, seen ${a.lastSeen}, delivery ${a.delivery}${hook}]  ${a.task}`);
      if (a.hooksNeverRan) io.out(`      ${HOOKS_HINT[a.kind] ?? 'hooks never ran for this session'}`);
      for (const c of a.claims) io.out(`      claims ${c}`);
    }
    if (others.length > 0) {
      io.out(listing.project === null ? 'live agents:' : 'other projects:');
      for (const line of others) io.out(`  ${line}`);
    }
    return 0;
  },
};
