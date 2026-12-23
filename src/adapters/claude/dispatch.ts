/**
 * `hook.js claude <event>`: parse the payload, find the hub and this Claude
 * process's session, record that hooks run, then hand over to the event's
 * handler. Hooks read liveness, never write it: no sweep, no revive.
 *
 * `doorbell` and `start-doorbell` carry a Stop and a SessionStart payload but
 * go to their own async handler, never to H3's `stop` (which would spend the
 * turn-end hold in a process whose output nobody reads) or to H1; it keeps
 * the hub context open until it is done.
 */
import { z } from '../../core/z';

import { noteHookRan } from '../../core/agents/delivery';
import { findSessionByHarness } from '../../core/agents/harness';
import type { HubContext } from '../../core/context';
import { isHubError } from '../../core/errors';
import type { Pid } from '../../core/schemas';
import type { HookAdapter } from '../hook';
import { claudeCapability } from './capabilities';
import { handleClaudeEvent, type ClaudeHookCall } from './events';
import { doorbell } from './events/doorbell';
import { claudeHarnessPid } from './harnessPid';
import { CLAUDE_EVENTS, ClaudePayload, isClaudeEvent } from './payloads';

/** What `openForHook` reports when the hub is at another schema version. */
const SchemaMismatch = z.object({ why: z.literal('schema'), found: z.int().nonnegative(), known: z.int().positive() });

type LookUp = Pick<ClaudeHookCall, 'noHub' | 'schema' | 'session'>;

/** The session, or null; `noHub` says why there is no usable hub at all. */
function lookUp(ctx: HubContext, harnessPid: Pid | null): LookUp {
  try {
    ctx.db();
    return { noHub: null, session: harnessPid === null ? null : findSessionByHarness(ctx, 'claude-code', harnessPid) };
  } catch (e) {
    if (!isHubError(e) || e.code !== 'HUB_UNAVAILABLE') throw e;
    const mismatch = SchemaMismatch.safeParse(e.details);
    if (mismatch.success) return { noHub: 'schema', schema: { found: mismatch.data.found, known: mismatch.data.known }, session: null };
    return { noHub: 'missing', session: null };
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
  let closeHere = true;
  try {
    const { noHub, schema, session } = lookUp(ctx, harnessPid);
    if (session) {
      try {
        noteHookRan(ctx, session.agent.session_id, claudeCapability(session.agent.harness_version));
      } catch (e) {
        deps.log.debug('could not record the hook run; next time', { error: e instanceof Error ? e.message : String(e) });
      }
    }
    const call: ClaudeHookCall = { payload, ctx: noHub ? null : ctx, noHub, ...(schema ? { schema } : {}), env: deps.env, session, harnessPid };
    const rings = event === 'doorbell' || event === 'start-doorbell';
    if (rings && (payload.hook_event_name === 'Stop' || payload.hook_event_name === 'SessionStart')) {
      closeHere = false;
      return doorbell({ ...call, payload }).finally(() => ctx.close());
    }
    return handleClaudeEvent(call);
  } finally {
    if (closeHere) ctx.close();
  }
};
