/**
 * 006 — hub names follow the session's name in its harness.
 *
 * - agents.title: that name (`SessionTitle`), as the hub last acted on it.
 *   NULL = none seen, or none the hub can use.
 * - agents.title_set: the name the hub last asked the harness to show, for a
 *   name the agent picked. Kept apart from `title`, because the harness can
 *   drop such a request (an interrupted prompt).
 * - agents.name_from: who chose the hub name: 'agent' (hub_register), 'env'
 *   (AGENT_HUB_NAME) or 'harness' (it follows `title`). NULL = the hub
 *   (name_auto = 1), or a row from before 006.
 * - former_names: a name a live session was renamed from still leads to it,
 *   until another session takes that name (core/agents/formerNames.ts). It
 *   goes with its session's row: ON DELETE CASCADE, so a v5 server's prune
 *   still works.
 *
 * Additive and nullable, no defaults (a running v5 MCP server keeps working;
 * see migration006.test.ts).
 */
export const sql = /* sql */ `
ALTER TABLE agents ADD COLUMN title TEXT
  CONSTRAINT agents_title_ck CHECK (length(title) BETWEEN 1 AND 200);
ALTER TABLE agents ADD COLUMN title_set TEXT
  CONSTRAINT agents_title_set_ck CHECK (length(title_set) BETWEEN 1 AND 200);
ALTER TABLE agents ADD COLUMN name_from TEXT
  CONSTRAINT agents_name_from_ck CHECK (name_from IN ('agent', 'env', 'harness'));

CREATE TABLE former_names (
  name       TEXT NOT NULL,
  session_id TEXT NOT NULL,
  CONSTRAINT former_names_pk PRIMARY KEY (name),
  CONSTRAINT former_names_session_fk FOREIGN KEY (session_id) REFERENCES agents (session_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX former_names_session_idx ON former_names (session_id);
`;
