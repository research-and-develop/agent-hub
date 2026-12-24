/** Our tools as Codex names them in a hook: it turns the server name's `-` into `_`. */
export const isHubTool = (toolName: string): boolean => toolName.startsWith('mcp__agent_hub__');
