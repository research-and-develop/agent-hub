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
import { handleClaudeEvent } from './events';
import { claudeHarnessPid } from './harnessPid';
import { CLAUDE_EVENTS, ClaudePayload, isClaudeEvent } from './payloads';

const NO_HUB = new Set(['HUB_UNAVAILABLE', 'NOT_A_GIT_REPO']);

/** The session, or null; `hub: false` when there is no usable hub at all. */
function lookUp(ctx: HubContext, harnessPid: Pid | null): { hub: boolean; session: HarnessSession | null } {
  try {
    ctx.db();
    return { hub: true, session: harnessPid === null ? null : findSessionByHarness(ctx, 'claude-code', harnessPid) };
  } catch (e) {
    if (isHubError(e) && NO_HUB.has(e.code)) return { hub: false, session: null };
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
    const { hub, session } = lookUp(ctx, harnessPid);
    if (session) {
      try {
        noteHookRan(ctx, session.agent.session_id, claudeCapability(session.agent.harness_version));
      } catch (e) {
        deps.log.debug('could not record the hook run; next time', { error: e instanceof Error ? e.message : String(e) });
      }
    }
    return handleClaudeEvent({ payload, ctx: hub ? ctx : null, session, harnessPid });
  } finally {
    ctx.close();
  }
};
