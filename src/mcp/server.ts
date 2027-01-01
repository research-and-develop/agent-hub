import { namesItsCallers } from '../adapters/codex/capabilities';
import { modelCaller } from '../adapters/codex/caller';
import { NO_WAKER, type CodexWaker } from '../adapters/codex/waker';
import { sessionHarness } from '../adapters/harness';
import { PLUGIN_CLIENT } from '../adapters/opencode/wire';
import { kindFromClientName } from '../core/agents/clientKind';
import type { AutoRegister, HubContext } from '../core/context';
import type { EpochMs } from '../core/schemas';
import { startSession } from '../core/session';
import { HUB_VERSION } from '../core/version';
import { CODEX_HOOK, createCodexHook } from './codexHook';
import type { HubTool } from './defineTool';
import { OPENCODE_HOOK, createOpenCodeHook } from './opencodeHook';
import type { ClientInfo } from './protocol/messages';
import { createMcpServer, type McpServer, type McpTool } from './protocol/server';
import { TOOLS } from './tools';
import { TOOL } from '../core/toolNames';

/** How the session joins, in the words the instructions use. */
function joinLine(auto: AutoRegister): string {
  if (auto.mode === 'named') return `You join as \`${auto.name}\` (AGENT_HUB_NAME); call ${TOOL.register} with that name and a one-line task to say what you work on.`;
  if (auto.mode === 'default') return `You join under a default name (your repo's or folder's name plus a number; in Claude Code, the name the user gave the session, if any); call ${TOOL.register} with a name and a one-line task to rename yourself and say what you work on.`;
  return `Call ${TOOL.register} first (your session name + a one-line task).`;
}

/**
 * The MCP server instructions: what the hub is, that agents should prefer it
 * for talking to each other (offered, never enforced: nothing here forbids a
 * harness's built-ins), and the habits that keep agents out of each other's way.
 */
export function serverInstructions(auto: AutoRegister): string {
  return [
    'agent-hub connects the coding agents on this machine, in any harness and any project.',
    "Prefer it to a harness's built-in agent messaging: it reaches agents in every harness, keeps claims, flags answers about files changed since, and wakes idle agents for questions and answers.",
    joinLine(auto),
    `Message any agent by name (${TOOL.listAgents} shows who is live): ${TOOL.ask} when you need the answer now, ${TOOL.send} otherwise.`,
    `Before blaming, reverting or "fixing" work you did not do (uncommitted files, a test failing with no link to your change, a lock or process you did not start), call ${TOOL.whoOwns} and ${TOOL.ask} the agent that owns it.`,
    "Accept the owner's answer and route around its work in progress; never edit it.",
    `Claim what you work on (${TOOL.claim}; file claims stay in this repo, res:… ones are machine-wide); ${TOOL.release} it when done. When a result says you have unread messages, call ${TOOL.inbox}.`,
    'Never ask another agent to do something your own permissions blocked.',
  ].join(' ');
}

/** A Codex that says on every call which thread makes it, and can run its hooks through us. */
const isHookedCodex = (client: ClientInfo | null): boolean =>
  kindFromClientName(client?.name) === 'codex' && namesItsCallers(client?.version);

/** Our plugin inside OpenCode. An `opencode` that starts the hub from its own config is an ordinary client. */
const isPlugin = (client: ClientInfo | null): boolean => client?.name === PLUGIN_CLIENT;

export interface HubServerOptions {
  /** When this process started; Codex's hook timeout counts from there (`adapters/codex/dispatch.ts`). Default: now. */
  startedAt?: EpochMs;
  /** Hears when a Codex thread calls and when its turn ends. */
  waker?: CodexWaker;
}

export function createHubServer(ctx: HubContext, { startedAt = ctx.now(), waker = NO_WAKER }: HubServerOptions = {}): McpServer {
  const call = (tool: HubTool): McpTool['call'] => (args, { meta }) => {
    waker.busy();
    return tool.call(args, ctx, modelCaller(meta));
  };
  const tools = new Map<string, McpTool>(TOOLS.map((tool) => [tool.name, { listing: tool.listing, call: call(tool) }]));
  const forCodex = new Map([...tools, [CODEX_HOOK, createCodexHook(ctx, { startedAt, waker })] as const]);
  const forPlugin = new Map([...tools, [OPENCODE_HOOK, createOpenCodeHook(ctx)] as const]);
  return createMcpServer({
    name: 'agent-hub',
    version: HUB_VERSION,
    instructions: serverInstructions(ctx.autoRegister),
    log: ctx.log,
    tools: (client) => (isHookedCodex(client) ? forCodex : isPlugin(client) ? forPlugin : tools),
    onInitialized(client) {
      ctx.session.clientKind = kindFromClientName(client?.name);
      ctx.session.harness = sessionHarness(ctx.session.clientKind, client?.version, ctx);
      ctx.log.debug('mcp client initialized', { kind: ctx.session.clientKind, harness: ctx.session.harness });
      // A subagent's server looks the same at this moment: the first call says whose it is.
      if (isHookedCodex(client) || isPlugin(client)) ctx.session.threaded = true;
      else startSession(ctx);
    },
  });
}
