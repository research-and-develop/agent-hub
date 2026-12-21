import { listAgents } from '../../core/agents/list';
import type { CliCommand } from '../command';

export const agents: CliCommand = {
  name: 'agents',
  summary: 'List live agents: name, harness, task, branch, claims.',
  options: { json: { type: 'boolean', default: false } },
  run({ values }, ctx, io) {
    const list = listAgents(ctx);
    if (values.json) {
      io.out(JSON.stringify(list));
      return 0;
    }
    if (list.length === 0) {
      io.out('No live agents.');
      return 0;
    }
    for (const a of list) {
      const hook = a.lastHook ? `, last hook ${a.lastHook}` : '';
      io.out(`${a.name}  [${a.kind}${a.branch ? ` @ ${a.branch}` : ''}, seen ${a.lastSeen}, delivery ${a.delivery}${hook}]  ${a.task}`);
      if (a.hooksNeverRan) io.out('    hooks never ran for this session: are the agent-hub hooks installed? (hub install claude)');
      for (const c of a.claims) io.out(`    claims ${c}`);
    }
    return 0;
  },
};
