/**
 * SessionStart: who the agent is on the hub, what it holds and what waits for
 * it. Codex sends it with the first prompt, and the session has just joined, so
 * the name is always known. A late answer may never be read: the orientation is
 * then made without its source, which leaves every cursor alone.
 */
import { TOOL } from '../../../core/toolNames';
import { capped, orientation } from '../../shared/orient';
import { addContext, type HookOutput } from '../output';
import type { SessionStartPayload } from '../payloads';
import type { CodexHookCall } from './index';

export function sessionStart({ payload, hub, me, joins, late }: CodexHookCall<SessionStartPayload>): HookOutput | null {
  if (me) return addContext('SessionStart', capped(orientation(hub, me, late() ? undefined : payload.source)));
  // It should have joined and could not (a busy hub): its next call tries again.
  if (joins) return null;
  return addContext('SessionStart', `agent-hub: this session is not registered. Before editing, call ${TOOL.register} with a name and a one-line task.`);
}
