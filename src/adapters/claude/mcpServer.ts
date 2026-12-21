/** The name agent-hub's MCP server is installed under in Claude Code (`hub install claude`). */
export const MCP_SERVER_NAME = 'agent-hub';

/** Claude Code names an MCP tool `mcp__<server>__<tool>`; this matches our server's tools. */
export const isHubTool = (toolName: string): boolean => toolName.startsWith(`mcp__${MCP_SERVER_NAME}__`);
