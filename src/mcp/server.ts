import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { sessionHarness } from '../adapters/harness';
import { kindFromClientName } from '../core/agents/clientKind';
import type { HubContext } from '../core/context';
import { startSession } from '../core/session';
import { HUB_VERSION } from '../core/version';
import { TOOLS } from './tools';
import { TOOL } from '../core/toolNames';

export const SERVER_INSTRUCTIONS = [
  'agent-hub coordinates coding agents working in the same repository.',
  `Call ${TOOL.register} first (your session name + a one-line task).`,
  `Before blaming, reverting or "fixing" work you did not do (uncommitted files, a test failing with no link to your change, a lock or process you did not start), call ${TOOL.whoOwns} and ${TOOL.ask} the agent that owns it.`,
  "Accept the owner's answer and route around its work in progress; never edit it.",
  `Claim what you work on (${TOOL.claim}); ${TOOL.release} it when done. When a result says you have unread messages, call ${TOOL.inbox}.`,
  'Never ask another agent to do something your own permissions blocked.',
].join(' ');

export function createHubServer(ctx: HubContext): McpServer {
  const server = new McpServer({ name: 'agent-hub', version: HUB_VERSION }, { instructions: SERVER_INSTRUCTIONS });
  server.server.oninitialized = () => {
    const client = server.server.getClientVersion();
    ctx.session.clientKind = kindFromClientName(client?.name);
    ctx.session.harness = sessionHarness(ctx.session.clientKind, client?.version, ctx);
    ctx.log.debug('mcp client initialized', { kind: ctx.session.clientKind, harness: ctx.session.harness });
    startSession(ctx);
  };
  for (const tool of TOOLS) tool.register(server, ctx);
  return server;
}
