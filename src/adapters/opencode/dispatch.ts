/**
 * One call of `opencode_hook`: read it, let the session join, record that hooks run
 * and which turn it is, and hand over to the event's handler.
 *
 * Every call names the session by its hub id (`sessionId.ts`), a subagent's too: the
 * plugin lets it act as its root session. Joining uses the server's own context but
 * waits for a lock no longer than a hook does.
 *
 * - **No late delivery:** the plugin gives a call up after 5 s. One that was cancelled
 *   or is `LATE_MS` old marks no message as shown. A `wait` has no deadline.
 * - **A `wait` never takes the session** from another live process: with one session
 *   open in two OpenCode servers, each would take it from the other for ever. Work does.
 */
import { looksLive } from '../../core/agents/liveness';
import { getAgent } from '../../core/agents/queries';
import type { HubContext } from '../../core/context';
import { HOOK_BUSY_TIMEOUT_MS, withBusyTimeout } from '../../core/db/open';
import { returnDoorbellWake } from '../../core/messages/doorbellWake';
import { AbsolutePath, type EpochMs, type SessionId } from '../../core/schemas';
import { enterThread } from '../../core/session';
import { createHookContext } from '../shared/hookContext';
import { joinedRow, recordHookRun } from '../shared/hookRun';
import { openCodeCapability } from './capabilities';
import { handleOpenCodeEvent, type HookEventCall } from './events';
import { opening } from './events/open';
import { wait } from './events/wait';
import { HookCall, type HookAnswer } from './wire';

/** How long the plugin waits for an answer, except to a `wait`. */
export const HOOK_DEADLINE_MS = 5_000;
/** A call this old may not mark a message as shown: half the deadline, so an answer that does still arrives in time. */
export const LATE_MS = HOOK_DEADLINE_MS / 2;

export interface OpenCodeHookDeps {
  /** The MCP server's own context. */
  ctx: HubContext;
  /** The session the call is for (`_meta.threadId`). */
  session: SessionId | undefined;
  /** Aborted once the plugin has given up on the call. */
  signal: AbortSignal;
  arrivedAt: EpochMs;
}

/** The answer, or null for none. Throws when the hub can't be used; the caller then answers nothing. */
export async function openCodeHookCall(args: unknown, { ctx, session, signal, arrivedAt }: OpenCodeHookDeps): Promise<HookAnswer | null> {
  const parsed = HookCall.safeParse(args);
  if (!parsed.success || session === undefined) {
    ctx.log.debug('hook call not handled', { ok: parsed.success, session: session ?? null });
    return null;
  }
  const call = parsed.data;
  const brief = <T>(work: () => T): T => withBusyTimeout(ctx.db(), HOOK_BUSY_TIMEOUT_MS, work);

  if (call.event === 'unwake') {
    brief(() => returnDoorbellWake(ctx, session, call.receipt));
    return null;
  }
  if (call.event === 'wait' && heldElsewhere(ctx, session)) return { kind: 'elsewhere' };

  const opened = call.event === 'open' ? opening(ctx, session) : null;
  brief(() => enterThread(ctx, { thread: session, root: session }));
  if (call.event === 'wait') return wait({ call, ctx, session, signal });

  const hub = createHookContext(call.event === 'edit' ? call.cwd : AbsolutePath.parse(ctx.cwd), { env: ctx.env, log: ctx.log, now: ctx.now, isPidAlive: ctx.isPidAlive });
  try {
    const me = joinedRow(ctx, hub);
    // Without a row although sessions join by themselves, the hub was busy: no answer, so the plugin asks again.
    if (call.event === 'open') return me || ctx.autoRegister.mode === 'off' ? opened : null;
    if (me && call.event !== 'edit') recordHookRun(hub, me, openCodeCapability(me.harness_version), call.turn);
    const event: HookEventCall = { call, hub, me, late: () => signal.aborted || ctx.now() - arrivedAt >= LATE_MS };
    return handleOpenCodeEvent(event);
  } finally {
    hub.close();
  }
}

function heldElsewhere(ctx: HubContext, session: SessionId): boolean {
  const row = getAgent(ctx.db(), session);
  return row !== null && row.pid !== ctx.pid && looksLive(row, ctx.now(), ctx.isPidAlive);
}
