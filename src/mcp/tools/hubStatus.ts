import { z } from 'zod';

import { readHubStatus } from '../../core/status';
import { HUB_VERSION } from '../../core/version';
import { defineTool } from '../defineTool';

export const hubStatus = defineTool({
  name: 'hub_status',
  title: 'Hub status',
  description:
    'Show where this repo\'s agent hub lives and how busy it is: live agents, active claims, unread messages. Call it to check the hub is reachable before coordinating with other agents.',
  input: z.object({}),
  run(_args, ctx) {
    const location = ctx.location();
    return { version: HUB_VERSION, source: location.source, ...readHubStatus(ctx.db(), location.path, ctx.now()) };
  },
});
