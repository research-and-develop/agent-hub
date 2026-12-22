/**
 * Entry point of dist/mcp.js — a stdio MCP server. Each agent starts its own
 * process; all of them share the machine's hub DB file. stdout is the protocol
 * channel, so this file (and everything it imports) logs to stderr only.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { createHubContext } from '../core/context';
import { startSessionRuntime } from './runtime';
import { createHubServer } from './server';

const ctx = createHubContext({ cwd: process.cwd(), env: process.env, defaultNames: true });
const server = createHubServer(ctx);
const runtime = startSessionRuntime(ctx);

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  runtime.stop();
  ctx.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
ctx.log.info('agent-hub MCP server ready', { cwd: ctx.cwd });
