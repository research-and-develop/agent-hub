/**
 * 002 — link sessions to their harness process; delivery cursors; waiters.
 *
 * Additive and nullable only, no defaults: a v1 MCP server still running
 * (it opened its connection before the upgrade) keeps writing rows that
 * leave every new column NULL, and every CHECK passes on NULL.
 *
 * - harness, harness_pid, harness_version: the harness process this session
 *   belongs to (claude-code: claude.exe's pid), so a hook can find its session.
 * - waiter_pid, waiter_seen_at, waiter_asked_at: the idle-wake waiter
 *   (`hub wait`); live when its pid is alive and seen < 2 min ago.
 * - nudged_upto, stop_held_upto: delivery cursors, message rowids
 *   (src/core/messages/cursors.ts). NULL reads as 0.
 * - hook_seen_at: when a hook last ran for this session.
 *
 * No pair CHECK: ADD COLUMN can't add a table constraint, and rebuilding
 * `agents` is out of scope. One helper writes the waiter columns together.
 */
export const sql = /* sql */ `
ALTER TABLE agents ADD COLUMN harness TEXT
  CONSTRAINT agents_harness_ck CHECK (harness IN ('claude-code', 'codex', 'opencode', 'gemini', 'hermes'));
ALTER TABLE agents ADD COLUMN harness_pid INTEGER CONSTRAINT agents_harness_pid_ck CHECK (harness_pid > 0);
ALTER TABLE agents ADD COLUMN harness_version TEXT;
ALTER TABLE agents ADD COLUMN waiter_pid INTEGER CONSTRAINT agents_waiter_pid_ck CHECK (waiter_pid > 0);
ALTER TABLE agents ADD COLUMN waiter_seen_at INTEGER;
ALTER TABLE agents ADD COLUMN waiter_asked_at INTEGER;
ALTER TABLE agents ADD COLUMN nudged_upto INTEGER CONSTRAINT agents_nudged_upto_ck CHECK (nudged_upto >= 0);
ALTER TABLE agents ADD COLUMN stop_held_upto INTEGER CONSTRAINT agents_stop_held_upto_ck CHECK (stop_held_upto >= 0);
ALTER TABLE agents ADD COLUMN hook_seen_at INTEGER;

-- One live session per harness process. v1 rows (harness_pid NULL) never collide.
CREATE UNIQUE INDEX agents_live_harness_pid_uq ON agents (harness, harness_pid)
  WHERE ended_at IS NULL AND harness_pid IS NOT NULL;
`;
