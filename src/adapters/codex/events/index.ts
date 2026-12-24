/** One handler per event, for the thread's own process. A subagent's calls reach the edit gate only (`../dispatch.ts`). */
import type { HubContext } from '../../../core/context';
import type { AgentRow } from '../../../core/db/rows';
import type { HookOutput } from '../output';
import type { CodexPayload } from '../payloads';
import { editGate } from './editGate';
import { inTurn } from './inTurn';
import { sessionStart } from './sessionStart';
import { stop } from './stop';

export interface CodexHookCall<P extends CodexPayload = CodexPayload> {
  payload: P;
  /** The hook's own context: short waits, no git process. */
  hub: HubContext;
  /** This thread's session; null when it has not joined. */
  me: AgentRow | null;
  /** Sessions join by themselves (AGENT_HUB_AUTO_REGISTER). */
  joins: boolean;
  /** Codex may have stopped waiting: from now on no message may count as shown. */
  late(): boolean;
}

export function handleCodexEvent(call: CodexHookCall): HookOutput | null {
  switch (call.payload.event) {
    case 'SessionStart':
      return sessionStart({ ...call, payload: call.payload });
    case 'UserPromptSubmit':
    case 'PostToolUse':
      return inTurn({ ...call, payload: call.payload });
    case 'PreToolUse':
      return editGate({ payload: call.payload, hub: call.hub, me: call.me });
    case 'Stop':
      return stop({ ...call, payload: call.payload });
  }
}
