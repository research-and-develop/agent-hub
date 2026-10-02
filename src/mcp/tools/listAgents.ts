import { z } from 'zod';

import { listAgents as listLive } from '../../core/agents/list';
import { defineTool } from '../defineTool';

export const listAgents = defineTool({
  name: 'list_agents',
  title: 'List live agents',
  description: 'Who else is working in this repo right now: name, harness, task, branch, and what each has claimed.',
  input: z.object({}),
  run: (_args, ctx) => ({ agents: listLive(ctx) }),
});
