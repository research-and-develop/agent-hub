/**
 * `codex_hook`: the tool Codex's hooks call (type `mcp_tool` in hooks.json).
 * Only a Codex that can use it gets it listed, and there it is hidden from the
 * model (`_meta.ui.visibility`). Not a `defineTool` tool, because a hook call is
 * no agent's question: it never answers `isError`, it carries no unread nudge,
 * and "nothing to say" is an empty content list. What an event means is the
 * adapter's (`adapters/codex/dispatch.ts`); any failure there answers nothing.
 */
import { setImmediate } from 'node:timers/promises';

import { codexHookCall } from '../adapters/codex/dispatch';
import { CODEX_HOOK } from '../adapters/codex/mcpServer';
import type { CodexWaker } from '../adapters/codex/waker';
import type { HubContext } from '../core/context';
import { isHubError } from '../core/errors';
import type { EpochMs } from '../core/schemas';
import type { McpTool } from './protocol/server';

export { CODEX_HOOK };

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

export function createCodexHook(ctx: HubContext, { startedAt, waker }: { startedAt: EpochMs; waker: CodexWaker }): McpTool {
  return {
    listing: () => ({
      name: CODEX_HOOK,
      title: 'agent-hub hook',
      description: 'Called by the agent-hub hooks, never by a model.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      _meta: { ui: { visibility: ['app'] } },
    }),
    async call(args, { meta, signal }) {
      // Only a model's call has an id: Codex hides this tool, so one that comes anyway gets words, not a hook's answer.
      if (meta.callId !== undefined) return text('This tool is for the agent-hub hooks only. Use the hub_ tools instead.');
      const arrivedAt = ctx.now();
      // A cancel that already waits behind this call in the pipe is read first.
      await setImmediate();
      try {
        const answer = codexHookCall(args, { ctx, thread: meta.threadId, signal, arrivedAt, startedAt, waker });
        return answer === null ? { content: [] } : text(JSON.stringify(answer));
      } catch (e) {
        if (isHubError(e)) ctx.log.debug('hook call without a usable hub; no answer', { error: `${e.code}: ${e.message}` });
        else ctx.log.warn('hook call failed; no answer (fail open)', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
        return { content: [] };
      }
    },
  };
}
