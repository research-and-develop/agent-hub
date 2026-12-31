/**
 * Entry point of dist/mcp.js — a stdio MCP server. Each agent starts its own
 * process; all of them share the machine's hub DB file. stdout is the protocol
 * channel, so this file (and everything it imports) logs to stderr only.
 */
import '../core/requireNode'; // first: on an older Node nothing below may run

import { fileURLToPath } from 'node:url';

import { wakerFor } from '../adapters/codex/waker';
import { serverBuildOf } from '../core/build';
import { createHubContext } from '../core/context';
import { EpochMs } from '../core/schemas';
import { serveStdio } from './protocol/stdio';
import { startSessionRuntime } from './runtime';
import { createHubServer } from './server';

const ctx = createHubContext({ cwd: process.cwd(), env: process.env, defaultNames: true, serverBuild: serverBuildOf(fileURLToPath(import.meta.url)) });
const server = createHubServer(ctx, { startedAt: EpochMs.parse(Math.round(performance.timeOrigin)), waker: wakerFor(ctx, process.argv.slice(2)) });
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

serveStdio(server, ctx.log, shutdown);
ctx.log.info('agent-hub MCP server ready', { cwd: ctx.cwd });
