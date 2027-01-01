/**
 * One call of `codex_hook`: read the payload, let the thread join, record that
 * hooks run and which turn it is, hand over to the event's handler, and tell the
 * waker whether the thread is busy.
 *
 * Hooks run inside the thread's MCP server, so a call must neither block it for
 * long nor deliver late. Joining uses the server's own context (it may create or
 * migrate the hub file, and asks git for the worktree) but waits for a lock no
 * longer than a hook does. Everything after it works on a hook context, and once
 * Codex may have stopped waiting (cancelled, or `LATE_MS` after it began to) no
 * message is marked as shown.
 */
import { noteHookRan } from '../../core/agents/delivery';
import { looksLive } from '../../core/agents/liveness';
import { getAgent } from '../../core/agents/queries';
import { readTurnState } from '../../core/agents/turn';
import { borrowsSession, type HubContext } from '../../core/context';
import { HOOK_BUSY_TIMEOUT_MS, withBusyTimeout } from '../../core/db/open';
import type { AgentRow } from '../../core/db/rows';
import type { EpochMs, SessionId } from '../../core/schemas';
import { enterThread } from '../../core/session';
import { noteTurn } from '../shared/digest';
import { createHookContext } from '../shared/hookContext';
import { codexCapability } from './capabilities';
import { handleCodexEvent } from './events';
import { editGate } from './events/editGate';
import { HOOK_TIMEOUT_S } from './mcpServer';
import type { HookOutput } from './output';
import { CodexPayload } from './payloads';
import type { CodexWaker } from './waker';

/** Our hooks' timeout in hooks.json. */
export const HOOK_TIMEOUT_MS = HOOK_TIMEOUT_S * 1000;
/** A call this old may not mark a message as shown: half the timeout, so an answer that does still arrives in time. */
export const LATE_MS = HOOK_TIMEOUT_MS / 2;

export interface CodexHookDeps {
  /** The MCP server's own context. */
  ctx: HubContext;
  /** The calling thread (`_meta.threadId`). */
  thread: SessionId | undefined;
  /** Aborted once Codex has given up on the call. */
  signal: AbortSignal;
  arrivedAt: EpochMs;
  /** When this server process started. */
  startedAt: EpochMs;
  waker: CodexWaker;
}

/**
 * When Codex began to wait. Its timeout includes starting the server, so the
 * process's first call counts from the start, if it came within one timeout.
 */
function waitingSince({ ctx, arrivedAt, startedAt }: CodexHookDeps): number {
  const first = ctx.session.thread === null;
  return first && arrivedAt - startedAt < HOOK_TIMEOUT_MS ? Math.min(startedAt, arrivedAt) : arrivedAt;
}

/** The answer, or null for none. Throws when the hub can't be used; the caller then answers nothing. */
export function codexHookCall(args: unknown, deps: CodexHookDeps): HookOutput | null {
  const { ctx, thread, signal } = deps;
  const parsed = CodexPayload.safeParse(args);
  if (!parsed.success || thread === undefined) {
    ctx.log.debug('hook call not handled', { ok: parsed.success, thread: thread ?? null });
    return null;
  }
  const payload = parsed.data;
  const since = waitingSince(deps);
  withBusyTimeout(ctx.db(), HOOK_BUSY_TIMEOUT_MS, () => enterThread(ctx, { thread, root: payload.session_id }));

  const hub = createHookContext(payload.cwd, { env: ctx.env, log: ctx.log, now: ctx.now, isPidAlive: ctx.isPidAlive });
  try {
    if (borrowsSession(ctx.session)) return payload.event === 'PreToolUse' ? editGate({ payload, hub, me: mainAgent(hub, payload.session_id) }) : null;
    return ownCall(payload, hub, deps, () => signal.aborted || ctx.now() - since >= LATE_MS);
  } finally {
    hub.close();
  }
}

/** A subagent acts as its main agent while that looks live; it records nothing. */
function mainAgent(hub: HubContext, root: SessionId): AgentRow | null {
  const row = getAgent(hub.db(), root);
  return row && looksLive(row, hub.now(), hub.isPidAlive) ? row : null;
}

/** A call of the thread this process serves. */
function ownCall(payload: CodexPayload, hub: HubContext, { ctx, waker }: CodexHookDeps, late: () => boolean): HookOutput | null {
  let ended = payload.event === 'Stop' && payload.turn_id !== undefined ? payload : null;
  try {
    const me = joined(ctx, hub);
    if (me) record(hub, me, payload);
    else ended = null;
    const answer = handleCodexEvent({ payload, hub, me, joins: ctx.autoRegister.mode !== 'off', late });
    if (answer !== null) ended = null;
    return answer;
  } finally {
    if (ended?.turn_id !== undefined) waker.turnEnded(ended.turn_id, ended.stop_hook_active === true);
    else waker.busy();
  }
}

/** This process's row; null when joining failed or is up to the agent. */
function joined(ctx: HubContext, hub: HubContext): AgentRow | null {
  const row = ctx.session.id === null ? null : getAgent(hub.db(), ctx.session.id);
  return row && row.ended_at === null && row.pid === ctx.pid ? row : null;
}

/** That hooks run, and the turn. A busy hub loses only this, after one wait; the event still gets its answer. */
function record(hub: HubContext, me: AgentRow, payload: CodexPayload): void {
  try {
    noteHookRan(hub, me.session_id, codexCapability(me.harness_version));
  } catch (e) {
    hub.log.debug('could not record the hook run or the turn; next time', { error: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (payload.event === 'SessionStart' || payload.turn_id === undefined) return;
  noteTurn(hub, me.session_id, payload.turn_id, readTurnState(hub.db(), me.session_id)?.turnId ?? null);
}
