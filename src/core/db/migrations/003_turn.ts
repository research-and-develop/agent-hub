/**
 * 003 — turn identity, for the doorbell (H4b).
 *
 * - turn_id: the harness's id (Claude Code's `prompt_id`) of the latest turn
 *   a hook saw for this session. A doorbell started by a turn's Stop stays
 *   current only while no later turn has started.
 * - stop_held_turn: the turn whose Stop the turn-end hook (H3) last held, so
 *   the doorbell started by that same Stop knows the agent is still busy.
 *
 * Additive and nullable, no defaults (a running v2 MCP server keeps working;
 * see migration003.test.ts).
 */
export const sql = /* sql */ `
ALTER TABLE agents ADD COLUMN turn_id TEXT
  CONSTRAINT agents_turn_id_ck CHECK (length(turn_id) BETWEEN 1 AND 128);
ALTER TABLE agents ADD COLUMN stop_held_turn TEXT
  CONSTRAINT agents_stop_held_turn_ck CHECK (length(stop_held_turn) BETWEEN 1 AND 128);
`;
