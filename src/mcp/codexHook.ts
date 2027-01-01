/**
 * `codex_hook`: the tool Codex's hooks call (type `mcp_tool` in hooks.json).
 * Only a Codex that can use it gets it listed, and there it is hidden from the
 * model (`_meta.ui.visibility`). What an event means is the adapter's
 * (`adapters/codex/dispatch.ts`).
 */
import { codexHookCall } from '../adapters/codex/dispatch';
import { CODEX_HOOK } from '../adapters/codex/mcpServer';
import type { CodexWaker } from '../adapters/codex/waker';
import type { HubContext } from '../core/context';
import type { EpochMs } from '../core/schemas';
import { createHookTool, hookText } from './hookTool';
import type { McpTool } from './protocol/server';

export { CODEX_HOOK };

export function createCodexHook(ctx: HubContext, { startedAt, waker }: { startedAt: EpochMs; waker: CodexWaker }): McpTool {
  const tool = createHookTool(ctx, {
    name: CODEX_HOOK,
    answer: (args, { meta, signal, arrivedAt }) => codexHookCall(args, { ctx, thread: meta.threadId, signal, arrivedAt, startedAt, waker }),
  });
  return {
    ...tool,
    async call(args, call) {
      // Only a model's call has an id: Codex hides this tool, so one that comes anyway gets words, not a hook's answer.
      if (call.meta.callId !== undefined) return hookText('This tool is for the agent-hub hooks only. Use the hub_ tools instead.');
      return tool.call(args, call);
    },
  };
}
