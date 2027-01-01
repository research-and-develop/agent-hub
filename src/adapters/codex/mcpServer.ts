/** How Codex names us: in its config, in its hooks, and in what it tells a hook. */

/** The name agent-hub's MCP server is installed under (`hub install codex`); the hooks name it too. */
export const MCP_SERVER_NAME = 'agent-hub';

/** The tool Codex's hooks call (`src/mcp/codexHook.ts`). */
export const CODEX_HOOK = 'codex_hook';

/** Our hooks' timeout in hooks.json, in seconds. It covers starting the server too. */
export const HOOK_TIMEOUT_S = 10;

/** The server's argument that leaves idle sessions asleep (`hub install codex --no-doorbell`). */
export const NO_WAKE = '--no-wake';

/** Our tools as Codex names them in a hook: it turns the server name's `-` into `_`. */
export const isHubTool = (toolName: string): boolean => toolName.startsWith('mcp__agent_hub__');
