import { z } from '../../core/z';

import { retentionFromEnv } from '../../core/retention';
import { readHubStatus } from '../../core/status';
import { HUB_VERSION } from '../../core/version';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const hubStatus = defineTool({
  name: TOOL.status,
  title: 'Hub status',
  description:
    'Show where this machine\'s agent hub lives, its schema and retention, and how busy it is: live agents and projects, active claims, unread messages. Call it to check the hub is reachable before coordinating with other agents.',
  input: z.object({}),
  run(_args, ctx) {
    const location = ctx.location();
    return { version: HUB_VERSION, source: location.source, ...readHubStatus(ctx.db(), location.path, ctx.now(), retentionFromEnv(ctx.env).days) };
  },
});
