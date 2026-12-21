import { z } from 'zod';

import { listAgents as listLive } from '../../core/agents/list';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const listAgents = defineTool({
  name: TOOL.listAgents,
  title: 'List live agents',
  description: 'Who else is working in this repo right now: name, harness, task, branch, and what each has claimed.',
  input: z.object({}),
  run: (_args, ctx) => ({ agents: listLive(ctx) }),
});
