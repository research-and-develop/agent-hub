/**
 * `opencode_hook`: the tool the OpenCode plugin's hooks call. Only the plugin gets it
 * listed, and it never offers it to a model. What an event means is the adapter's
 * (`adapters/opencode/dispatch.ts`).
 */
import { openCodeHookCall } from '../adapters/opencode/dispatch';
import { OPENCODE_HOOK } from '../adapters/opencode/wire';
import type { HubContext } from '../core/context';
import { createHookTool } from './hookTool';
import type { McpTool } from './protocol/server';

export { OPENCODE_HOOK };

export const createOpenCodeHook = (ctx: HubContext): McpTool =>
  createHookTool(ctx, {
    name: OPENCODE_HOOK,
    answer: (args, { meta, signal, arrivedAt }) => openCodeHookCall(args, { ctx, session: meta.threadId, signal, arrivedAt }),
  });
