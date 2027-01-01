/**
 * A hidden tool that a harness's hooks call in the session's own server. Not a
 * `defineTool` tool, because a hook call is no agent's question: it never answers
 * `isError`, it carries no unread nudge, and "nothing to say" is an empty content
 * list. What an event means is the adapter's; any failure there answers nothing.
 */
import { setImmediate } from 'node:timers/promises';

import type { HubContext } from '../core/context';
import { isHubError } from '../core/errors';
import type { EpochMs } from '../core/schemas';
import type { ToolCall } from './protocol/messages';
import type { McpTool } from './protocol/server';

export const hookText = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

export interface HookToolSpec {
  name: string;
  /** The answer, sent as JSON; null for none. */
  answer(args: unknown, call: ToolCall & { arrivedAt: EpochMs }): object | null | Promise<object | null>;
}

export function createHookTool(ctx: HubContext, { name, answer }: HookToolSpec): McpTool {
  return {
    listing: () => ({
      name,
      title: 'agent-hub hook',
      description: 'Called by the agent-hub hooks, never by a model.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: true },
      _meta: { ui: { visibility: ['app'] } },
    }),
    async call(args, call) {
      const arrivedAt = ctx.now();
      // A cancel that already waits behind this call in the pipe is read first.
      await setImmediate();
      try {
        const given = await answer(args, { ...call, arrivedAt });
        return given === null ? { content: [] } : hookText(JSON.stringify(given));
      } catch (e) {
        if (isHubError(e)) ctx.log.debug('hook call without a usable hub; no answer', { error: `${e.code}: ${e.message}` });
        else ctx.log.warn('hook call failed; no answer (fail open)', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
        return { content: [] };
      }
    },
  };
}
