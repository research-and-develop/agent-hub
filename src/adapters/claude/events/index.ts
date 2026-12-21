/**
 * One handler per event. Each owns a file in this directory (H1 sessionStart,
 * H2 inTurn, H3 stop, H5 editGate; H4b adds the doorbell); until its task
 * lands, an event produces no output.
 */
import type { HubContext } from '../../../core/context';
import type { HarnessSession } from '../../../core/agents/harness';
import type { Pid } from '../../../core/schemas';
import type { HookOutput } from '../output';
import type { ClaudePayload } from '../payloads';

export interface ClaudeHookCall<P extends ClaudePayload = ClaudePayload> {
  payload: P;
  /** null: no usable hub here (none yet, another schema version, not a git repo). */
  ctx: HubContext | null;
  /** The session this Claude process belongs to, if registered (`live` or `sleeping`). */
  session: HarnessSession | null;
  /** Claude Code's pid by the adapter's rule; null if it can't be known. */
  harnessPid: Pid | null;
}

export function handleClaudeEvent(call: ClaudeHookCall): HookOutput | null {
  switch (call.payload.hook_event_name) {
    case 'SessionStart': // H1
    case 'UserPromptSubmit': // H2
    case 'PostToolUse': // H2
    case 'PreToolUse': // H5
    case 'Stop': // H3
      return null;
  }
}
