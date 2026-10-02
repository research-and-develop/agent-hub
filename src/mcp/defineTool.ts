/**
 * The ONLY way to declare an MCP tool — this repo's `withErrorHandling`.
 *
 * - `input` is a zod object built from src/core/schemas. The SDK advertises
 *   it as JSON Schema (io: "input", so codecs show their wire form) and
 *   parses (= decodes) arguments with it, so `run` receives branded,
 *   normalised domain values.
 * - `run` returns a JSON-serialisable value; it is sent as pretty JSON text.
 * - A thrown HubError becomes an `isError` result "CODE: message" the agent
 *   can act on. Anything else is logged (stderr) and reported as INTERNAL
 *   WITHOUT its raw text — never echo an unexpected error to the client.
 *
 * - While the caller has unread messages, every result gets a second text
 *   block "agent-hub: N unread messages … — call inbox". That is pull-level
 *   delivery reaching an agent mid-turn, on whatever hub tool it calls next.
 *   Tools that ARE the inbox opt out with `nudge: false`.
 *
 * Guarded by src/mcp/tools/tools.test.ts: every file in tools/ exports a
 * defineTool result and is listed in TOOLS.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { HubContext } from '../core/context';
import { isHubError } from '../core/errors';
import { unreadNudge } from '../core/messages/inbox';

export const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;

export interface ToolSpec<S extends z.ZodObject> {
  name: string;
  title: string;
  /** What the tool does AND when an agent should reach for it. */
  description: string;
  input: S;
  /** Append the unread-messages nudge to results (default true). */
  nudge?: boolean;
  run(args: z.output<S>, ctx: HubContext): unknown;
}

export interface HubTool {
  readonly name: string;
  readonly input: z.ZodObject;
  /** Invoke directly (tests, CLI) with RAW args: parses them first. */
  call(rawArgs: unknown, ctx: HubContext): Promise<CallToolResult>;
  register(server: McpServer, ctx: HubContext): void;
}

function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

/** Never let the nudge break a result: it is a courtesy, not the answer. */
function withNudge(result: CallToolResult, ctx: HubContext): CallToolResult {
  const me = ctx.session.id;
  if (!me) return result;
  try {
    const nudge = unreadNudge(ctx, me);
    return nudge ? { ...result, content: [...result.content, { type: 'text', text: nudge }] } : result;
  } catch (e) {
    ctx.log.warn('unread nudge failed', { error: e instanceof Error ? e.message : String(e) });
    return result;
  }
}

async function execute<S extends z.ZodObject>(spec: ToolSpec<S>, args: z.output<S>, ctx: HubContext): Promise<CallToolResult> {
  try {
    const value = await spec.run(args, ctx);
    const result = textResult(JSON.stringify(value ?? null, null, 2));
    return spec.nudge === false ? result : withNudge(result, ctx);
  } catch (e) {
    if (isHubError(e)) return textResult(`${e.code}: ${e.message}`, true);
    ctx.log.error('tool failed unexpectedly', {
      tool: spec.name,
      error: e instanceof Error ? (e.stack ?? e.message) : String(e),
    });
    return textResult('INTERNAL: the hub hit an unexpected error; details are in the hub log (stderr).', true);
  }
}

export function defineTool<S extends z.ZodObject>(spec: ToolSpec<S>): HubTool {
  if (!TOOL_NAME_RE.test(spec.name)) throw new Error(`tool name "${spec.name}" must be snake_case`);
  return {
    name: spec.name,
    input: spec.input,
    async call(rawArgs, ctx) {
      const parsed = spec.input.safeParse(rawArgs);
      if (!parsed.success) {
        return textResult(`INVALID_INPUT: ${z.prettifyError(parsed.error)}`, true);
      }
      return execute(spec, parsed.data, ctx);
    },
    register(server, ctx) {
      // Widen to the concrete ZodObject: the SDK's callback type is a
      // conditional over the schema that TS cannot resolve for a generic S.
      // The SDK parses args with this same schema, so they ARE z.output<S>.
      const inputSchema: z.ZodObject = spec.input;
      server.registerTool(
        spec.name,
        { title: spec.title, description: spec.description, inputSchema },
        (args) => execute(spec, args as z.output<S>, ctx),
      );
    },
  };
}
