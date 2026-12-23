/**
 * 005 — which build of the MCP server a session runs.
 *
 * - agents.server_build: a hash of the dist/mcp.js its server process started
 *   from (`ServerBuild`, core/build.ts), so `hub status` can name the sessions
 *   to restart after a rebuild. NULL = a server from before 005, or a file
 *   that couldn't be read.
 *
 * Additive and nullable, no defaults (a running v4 MCP server keeps working;
 * see migration005.test.ts).
 */
export const sql = /* sql */ `
ALTER TABLE agents ADD COLUMN server_build TEXT
  CONSTRAINT agents_server_build_ck CHECK (length(server_build) BETWEEN 1 AND 64);
`;
