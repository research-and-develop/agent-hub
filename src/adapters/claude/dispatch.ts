/**
 * `hook.js claude <event>`: parse the payload, find the hub and this Claude
 * process's session, record that hooks run, then hand over to the event's
 * handler. Hooks read liveness, never write it: no sweep, no revive.
 */
import { noteHookRan } from '../../core/agents/delivery';
import { findSessionByHarness, type HarnessSession } from '../../core/agents/harness';
import type { HubContext } from '../../core/context';
import { isHubError } from '../../core/errors';
import type { Pid } from '../../core/schemas';
import type { HookAdapter } from '../hook';
import { claudeCapability } from './capabilities';
import { handleClaudeEvent, type ClaudeHookCall } from './events';
import { claudeHarnessPid } from './harnessPid';
import { CLAUDE_EVENTS, ClaudePayload, isClaudeEvent } from './payloads';

/** The session, or null; `noHub` says why there is no usable hub at all. */
function lookUp(ctx: HubContext, harnessPid: Pid | null): { noHub: ClaudeHookCall['noHub']; session: HarnessSession | null } {
  try {
    ctx.db();
    return { noHub: null, session: harnessPid === null ? null : findSessionByHarness(ctx, 'claude-code', harnessPid) };
  } catch (e) {
    if (isHubError(e) && e.code === 'HUB_UNAVAILABLE') return { noHub: 'missing', session: null };
    if (isHubError(e) && e.code === 'NOT_A_GIT_REPO') return { noHub: 'not-a-repo', session: null };
    throw e;
  }
}

export const claudeHook: HookAdapter = (event, input, deps) => {
  if (!isClaudeEvent(event)) return null;
  const parsed = ClaudePayload.safeParse(input);
  if (!parsed.success || parsed.data.hook_event_name !== CLAUDE_EVENTS[event]) {
    deps.log.debug('hook payload not handled', { event, ok: parsed.success });
    return null;
  }
  const payload = parsed.data;
  const harnessPid = claudeHarnessPid(deps.env, deps.ppid);
  const ctx = deps.openContext(payload.cwd);
  try {
    const { noHub, session } = lookUp(ctx, harnessPid);
    if (session) {
      try {
        noteHookRan(ctx, session.agent.session_id, claudeCapability(session.agent.harness_version));
      } catch (e) {
        deps.log.debug('could not record the hook run; next time', { error: e instanceof Error ? e.message : String(e) });
      }
    }
    return handleClaudeEvent({ payload, ctx: noHub ? null : ctx, noHub, env: deps.env, session, harnessPid });
  } finally {
    ctx.close();
  }
};
