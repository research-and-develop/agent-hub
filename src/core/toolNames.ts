/**
 * The agent-hub MCP tool names. Every text an agent reads (tool results,
 * errors, server instructions, hook output, `hub wait`) names a tool through
 * this map, so a rename reaches every mention. All carry the `hub_` prefix:
 * a harness that shows bare tool names can't confuse `hub_reply` with a mail
 * server's `reply`. Guard: `src/mcp/tools/tools.test.ts`.
 */
export const TOOL = {
  register: 'hub_register',
  listAgents: 'hub_list_agents',
  whoOwns: 'hub_who_owns',
  checkConflicts: 'hub_check_conflicts',
  claim: 'hub_claim',
  release: 'hub_release',
  send: 'hub_send',
  ask: 'hub_ask',
  reply: 'hub_reply',
  withdraw: 'hub_withdraw',
  inbox: 'hub_inbox',
  readMessages: 'hub_read_messages',
  status: 'hub_status',
} as const;
export type ToolName = (typeof TOOL)[keyof typeof TOOL];
