/**
 * 001 — registry, claims, messages.
 *
 * Conventions (guarded by migrations.test.ts):
 * - STRICT tables: SQLite enforces column types instead of coercing.
 * - Every constraint is named `<table>_<what>_<pk|fk|ck|uq>` and every index
 *   `<table>_<what>_<idx|uq>`, so an error names the rule it broke.
 * - Times are INTEGER epoch ms. Ids are lowercase UUID TEXT.
 * - Claim/message targets are stored as the CANONICAL target string
 *   (ClaimTargetString encode), so equality is plain string equality.
 */
export const sql = /* sql */ `
CREATE TABLE agents (
  session_id   TEXT    NOT NULL,
  name         TEXT    NOT NULL,
  kind         TEXT    NOT NULL,
  pid          INTEGER NOT NULL,
  worktree     TEXT    NOT NULL,
  branch       TEXT,
  head_sha     TEXT,
  task         TEXT    NOT NULL,
  delivery     TEXT    NOT NULL DEFAULT 'pull',
  started_at   INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  ended_at     INTEGER,
  CONSTRAINT agents_pk PRIMARY KEY (session_id),
  CONSTRAINT agents_kind_ck CHECK (kind IN ('claude-code', 'codex', 'opencode', 'gemini', 'hermes', 'other')),
  CONSTRAINT agents_delivery_ck CHECK (delivery IN ('pull', 'in-turn', 'turn-end', 'idle-wake')),
  CONSTRAINT agents_ended_after_start_ck CHECK (ended_at IS NULL OR ended_at >= started_at)
) STRICT;

-- A name is an address: at most one LIVE session may hold it.
CREATE UNIQUE INDEX agents_live_name_uq ON agents (name) WHERE ended_at IS NULL;

CREATE TABLE claims (
  id          TEXT    NOT NULL,
  session_id  TEXT    NOT NULL,
  target_key  TEXT    NOT NULL,
  target_kind TEXT    NOT NULL,
  -- The path part of a file/dir/symbol target, for overlap lookups; NULL for resources.
  target_path TEXT,
  reason      TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  released_at INTEGER,
  CONSTRAINT claims_pk PRIMARY KEY (id),
  CONSTRAINT claims_session_fk FOREIGN KEY (session_id) REFERENCES agents (session_id),
  CONSTRAINT claims_target_kind_ck CHECK (target_kind IN ('file', 'dir', 'symbol', 'resource')),
  CONSTRAINT claims_path_iff_not_resource_ck CHECK ((target_kind = 'resource') = (target_path IS NULL)),
  CONSTRAINT claims_expiry_after_create_ck CHECK (expires_at > created_at)
) STRICT;

-- Re-claiming the same target renews the existing claim instead of stacking.
CREATE UNIQUE INDEX claims_active_session_target_uq ON claims (session_id, target_key) WHERE released_at IS NULL;
CREATE INDEX claims_active_path_idx ON claims (target_path) WHERE released_at IS NULL;

CREATE TABLE messages (
  id             TEXT    NOT NULL,
  thread_id      TEXT    NOT NULL,
  from_session   TEXT    NOT NULL,
  to_session     TEXT    NOT NULL,
  kind           TEXT    NOT NULL,
  about_key      TEXT,
  -- The claim the message was about when sent; once released, the message is "obsolete".
  about_claim_id TEXT,
  body           TEXT    NOT NULL,
  sender_head    TEXT,
  reply_to       TEXT,
  created_at     INTEGER NOT NULL,
  wait_until     INTEGER,
  read_at        INTEGER,
  -- When a waiter (hub wait) woke the recipient for it: once only, rate-limited per sender.
  notified_at    INTEGER,
  closed_at      INTEGER,
  closed_reason  TEXT,
  CONSTRAINT messages_pk PRIMARY KEY (id),
  CONSTRAINT messages_from_session_fk FOREIGN KEY (from_session) REFERENCES agents (session_id),
  CONSTRAINT messages_to_session_fk FOREIGN KEY (to_session) REFERENCES agents (session_id),
  CONSTRAINT messages_about_claim_fk FOREIGN KEY (about_claim_id) REFERENCES claims (id),
  CONSTRAINT messages_reply_to_fk FOREIGN KEY (reply_to) REFERENCES messages (id),
  CONSTRAINT messages_kind_ck CHECK (kind IN ('question', 'notice')),
  CONSTRAINT messages_not_to_self_ck CHECK (from_session <> to_session),
  CONSTRAINT messages_wait_only_question_ck CHECK (wait_until IS NULL OR kind = 'question'),
  CONSTRAINT messages_wait_after_create_ck CHECK (wait_until IS NULL OR wait_until > created_at),
  CONSTRAINT messages_claim_needs_about_ck CHECK (about_claim_id IS NULL OR about_key IS NOT NULL),
  CONSTRAINT messages_closed_reason_ck CHECK (closed_reason IN ('answered', 'withdrawn', 'superseded')),
  CONSTRAINT messages_closed_pair_ck CHECK ((closed_at IS NULL) = (closed_reason IS NULL))
) STRICT;

CREATE INDEX messages_inbox_idx ON messages (to_session, closed_at, created_at);
CREATE INDEX messages_thread_idx ON messages (thread_id, created_at);
CREATE INDEX messages_reply_to_idx ON messages (reply_to);
`;
