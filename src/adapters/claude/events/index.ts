/**
 * One handler per event. Each owns a file in this directory (H1 sessionStart,
 * H2 inTurn, H3 stop, H5 editGate). The doorbell (H4b, `doorbell.ts`) is
 * async and dispatched before this switch (`dispatch.ts`), never as `Stop`.
 */
import type { HubContext } from '../../../core/context';
import type { HarnessSession } from '../../../core/agents/harness';
import type { Pid } from '../../../core/schemas';
import type { HookOutput } from '../output';
import type { ClaudePayload } from '../payloads';
import { editGate } from './editGate';
import { inTurn } from './inTurn';
import { sessionStart } from './sessionStart';
import { stop } from './stop';

export interface ClaudeHookCall<P extends ClaudePayload = ClaudePayload> {
  payload: P;
  /** null: no usable hub here; `noHub` says why. */
  ctx: HubContext | null;
  /** `missing`: no hub file yet (or an unreadable one); `schema`: the file is at another schema version than this build. */
  noHub: 'missing' | 'schema' | null;
  /** With `noHub: 'schema'`: the file's version and this build's. */
  schema?: { found: number; known: number };
  /** The hook process's environment (AGENT_HUB_NAME, CLAUDE_PID). */
  env: NodeJS.ProcessEnv;
  /** The session this Claude process belongs to, if registered (`live` or `sleeping`). */
  session: HarnessSession | null;
  /** Claude Code's pid by the adapter's rule; null if it can't be known. */
  harnessPid: Pid | null;
}

export function handleClaudeEvent(call: ClaudeHookCall): HookOutput | null {
  switch (call.payload.hook_event_name) {
    case 'SessionStart':
      return sessionStart({ ...call, payload: call.payload });
    case 'UserPromptSubmit':
    case 'PostToolUse':
      return inTurn({ ...call, payload: call.payload });
    case 'Stop':
      return stop({ ...call, payload: call.payload });
    case 'PreToolUse':
      return editGate({ ...call, payload: call.payload });
  }
}
