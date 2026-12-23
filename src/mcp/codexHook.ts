/**
 * `codex_hook`: the tool Codex's hooks call (type `mcp_tool` in hooks.json).
 * Only a Codex that can use it gets it listed, and there it is hidden from the
 * model (`_meta.ui.visibility`). Not a `defineTool` tool, because a hook call is
 * no agent's question: it never answers `isError`, it carries no unread nudge,
 * and "nothing to say" is an empty content list.
 *
 * For now it says nothing to every event; the events come with the adapter's
 * dispatch.
 */
import type { McpTool } from './protocol/server';

export const CODEX_HOOK = 'codex_hook';

export const codexHook: McpTool = {
  listing: () => ({
    name: CODEX_HOOK,
    title: 'agent-hub hook',
    description: 'Called by the agent-hub hooks, never by a model.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    _meta: { ui: { visibility: ['app'] } },
  }),
  async call(_args, { meta }) {
    // Only a model's call has an id: Codex hides this tool, so one that comes anyway gets words, not a hook's answer.
    if (meta.callId !== undefined) return { content: [{ type: 'text', text: 'This tool is for the agent-hub hooks only. Use the hub_ tools instead.' }] };
    return { content: [] };
  },
};
