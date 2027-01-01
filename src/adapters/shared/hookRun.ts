/** What a hook that runs inside the session's own server process does before its event: find the session's row, and record that hooks run. */
import { noteHookRan } from '../../core/agents/delivery';
import { getAgent } from '../../core/agents/queries';
import { readTurnState } from '../../core/agents/turn';
import type { HubContext } from '../../core/context';
import type { AgentRow } from '../../core/db/rows';
import type { DeliveryLevel, PromptId } from '../../core/schemas';
import { noteTurn } from './digest';

/** This process's row; null when joining failed or is up to the agent. */
export function joinedRow(ctx: HubContext, hub: HubContext): AgentRow | null {
  const row = ctx.session.id === null ? null : getAgent(hub.db(), ctx.session.id);
  return row && row.ended_at === null && row.pid === ctx.pid ? row : null;
}

/** That hooks run, and the turn. A busy hub loses only this, after one wait; the event still gets its answer. */
export function recordHookRun(hub: HubContext, me: AgentRow, capability: DeliveryLevel, turn: PromptId | undefined): void {
  try {
    noteHookRan(hub, me.session_id, capability);
  } catch (e) {
    hub.log.debug('could not record the hook run or the turn; next time', { error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (turn === undefined) return;
  noteTurn(hub, me.session_id, turn, readTurnState(hub.db(), me.session_id)?.turnId ?? null);
}
