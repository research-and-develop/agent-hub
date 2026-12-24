/** The edit gate for patches (PreToolUse on `apply_patch`). Still to come (plan 2026-12-23, H2): until then every patch goes through. */
import type { HubContext } from '../../../core/context';
import type { AgentRow } from '../../../core/db/rows';
import type { HookOutput } from '../output';
import type { PreToolUsePayload } from '../payloads';

export interface PatchCall {
  payload: PreToolUsePayload;
  hub: HubContext;
  /** Whose claims don't block: the thread's session, or for a subagent its main agent's; null when there is none. */
  me: AgentRow | null;
}

export function editGate(_call: PatchCall): HookOutput | null {
  return null;
}
