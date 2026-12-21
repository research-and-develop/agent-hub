/**
 * 004 — the machine-wide hub: projects, default names, prune bookkeeping.
 *
 * - agents.project, claims.project: the normalised common git dir
 *   (`ProjectId`, core/project.ts). NULL = no readable repo; NULL never
 *   matches anything (SQL compares with `=`, never `IS`). Claims copy the
 *   holder's project for file/dir/symbol targets; resource claims leave it
 *   NULL (machine-wide). Rows from before 004 stay NULL (legacy).
 * - agents.name_auto: 1 = a default name the hub chose; NULL or 0 = an
 *   explicit name (test with `coalesce(name_auto, 0) = 0`).
 * - meta: small machine-wide counters; `last_prune_at` throttles the
 *   pruning run (seeded 0 = never pruned).
 * - indexes for listing by project and for pruning by age.
 *
 * Additive and nullable, no defaults (a running v3 MCP server keeps working;
 * see migration004.test.ts).
 */
export const sql = /* sql */ `
ALTER TABLE agents ADD COLUMN project TEXT
  CONSTRAINT agents_project_ck CHECK (length(project) BETWEEN 1 AND 32767);
ALTER TABLE agents ADD COLUMN name_auto INTEGER
  CONSTRAINT agents_name_auto_ck CHECK (name_auto IN (0, 1));
ALTER TABLE claims ADD COLUMN project TEXT
  CONSTRAINT claims_project_ck CHECK (length(project) BETWEEN 1 AND 32767);

CREATE TABLE meta (
  key   TEXT    NOT NULL CONSTRAINT meta_key_ck CHECK (length(key) BETWEEN 1 AND 64),
  value INTEGER NOT NULL,
  CONSTRAINT meta_pk PRIMARY KEY (key)
) STRICT;
INSERT INTO meta (key, value) VALUES ('last_prune_at', 0);

CREATE INDEX agents_live_project_idx ON agents (project) WHERE ended_at IS NULL;
CREATE INDEX agents_ended_at_idx ON agents (ended_at);
CREATE INDEX messages_created_at_idx ON messages (created_at);
`;
