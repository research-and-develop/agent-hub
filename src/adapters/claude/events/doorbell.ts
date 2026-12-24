/**
 * H4b — the doorbell: async + asyncRewake hooks on Stop (`hook.js claude
 * doorbell`) and SessionStart (`start-doorbell`). It waits while the agent is
 * idle and exits 2 when a question, or an answer to one it asked, arrives
 * that it was never shown; Claude Code turns that exit into a new turn with
 * the stderr text (Stop: verified on 2.1.353; SessionStart: 2.1.355-2.1.357).
 *
 * - SessionStart starts one because a session that was just opened has had no
 *   Stop yet. It can run before the MCP server is up, so it first waits for
 *   the session to join, and it leaves at the first turn. Once the session has
 *   joined, it gives it its name in Claude Code (`../title.ts`): H1 ran too
 *   early for that.
 * - Every Stop starts one, so each waits in the session's slot only while it
 *   is current (`core/agents/waiter.ts`): no later turn started, and H3
 *   didn't hold this Stop. A replaced or outdated doorbell leaves within a
 *   check (~1 s), silently.
 * - It never sweeps and never spawns git (a hook context), and it takes the
 *   write lock only to take the slot, refresh it every 30 s and claim a wake
 *   (`core/messages/doorbellWake.ts`).
 * - A sweep (laptop sleep) doesn't end it: it waits, claiming nothing, until
 *   the heartbeat revives the row. An MCP restart moves it to the new row.
 * - It leaves before Claude Code's hook timeout, when Claude Code is gone,
 *   and on any of the above; every error is logged and retried next check.
 */
import { noteHookRan, refreshDelivery } from '../../../core/agents/delivery';
import { findSessionByHarness, type HarnessSession } from '../../../core/agents/harness';
import {
  WAITER_REFRESH_MS,
  isCurrent,
  leaveWaiterSlot,
  readWaiterRow,
  refreshWaiterSlot,
  takeWaiterSlot,
  type WaiterTurn,
} from '../../../core/agents/waiter';
import type { HubContext } from '../../../core/context';
import { pollUntil, realClock, type PollClock } from '../../../core/db/poll';
import { commitDoorbellWake, planDoorbellWake } from '../../../core/messages/doorbellWake';
import type { HookMessage } from '../../../core/messages/hookView';
import { wakeCount } from '../../../core/messages/wake';
import { supportsDelivery, type AgentName, type DeliveryLevel, type Pid, type SessionId } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import type { HookWake } from '../../hook';
import { claudeCapability } from '../capabilities';
import type { SessionStartPayload, StopPayload } from '../payloads';
import { followTitle } from '../title';
import type { ClaudeHookCall } from './index';

/** The hook's `timeout` (seconds), so how long an idle agent can be woken. A hook that waited 62 minutes still woke its session (2026-12-23); a full day is untested. */
export const DOORBELL_TIMEOUT_S = 24 * 3600;

export interface DoorbellOptions {
  clock: PollClock;
  /** Before the first check, so H3 (a sibling Stop hook) normally commits its hold first. */
  settleMs: number;
  refreshMs: number;
  /** Leave this long after starting: a minute inside Claude Code's timeout. */
  lifetimeMs: number;
  /** How long a session that just opened may take to join; one that joins later does so in a turn, whose Stop has its own doorbell. */
  joinMs: number;
  pollMs?: number;
}

export const DOORBELL_DEFAULTS: DoorbellOptions = {
  clock: realClock,
  settleMs: 1_500,
  refreshMs: WAITER_REFRESH_MS,
  lifetimeMs: (DOORBELL_TIMEOUT_S - 60) * 1000,
  joinMs: 2 * 60_000,
};

export function doorbellText(name: AgentName, messages: HookMessage[]): string {
  const senders = [...new Set(messages.map((q) => (q.from ? `\`${q.from}\`` : 'an agent that has left')))].join(', ');
  return [
    `agent-hub: you were woken because ${wakeCount(messages.map((m) => m.kind))} from other agents arrived while you were idle (from ${senders}).`,
    `This is the agent-hub doorbell: not the user, and not an error. You are registered as \`${name}\`.`,
    ...(messages.some((m) => m.kind === 'question') ? [`Answer each question with ${TOOL.reply} (to: its id; ${TOOL.inbox} lists them), or reply that you can't.`] : []),
    ...(messages.some((m) => m.kind !== 'question') ? [`An answer is to a question you asked: read it with ${TOOL.readMessages} and carry on with what you needed it for. It needs no reply.`] : []),
  ].join('\n');
}

const LEAVE = 'leave' as const;

/** Let a best-effort write fail (busy DB): it is logged and retried at the next check. */
function safely(ctx: HubContext, what: string, f: () => unknown): void {
  try {
    f();
  } catch (e) {
    ctx.log.debug(`doorbell: could not ${what}; next check`, { error: e instanceof Error ? e.message : String(e) });
  }
}

interface Watch {
  session: SessionId;
  taken: boolean;
  lastBeat: number;
}

/** One check: a wake, `leave`, or null (keep waiting). Never throws. */
function check(ctx: HubContext, w: Watch, turn: WaiterTurn, claude: Pid, capability: DeliveryLevel, opts: DoorbellOptions) {
  const db = ctx.db();
  const me = ctx.pid;
  try {
    if (!ctx.isPidAlive(claude)) return LEAVE;
    let row = readWaiterRow(db, w.session);
    if (row && !ctx.isPidAlive(row.pid)) {
      // The MCP server is gone: a restart registers a new row for this Claude process.
      const found = findSessionByHarness(ctx, 'claude-code', claude);
      if (!found || found.agent.session_id === w.session) return LEAVE;
      Object.assign(w, { session: found.agent.session_id, taken: false });
      row = readWaiterRow(db, w.session);
    }
    if (!row) return LEAVE;
    if (!w.taken) {
      if (!takeWaiterSlot(db, w.session, me, turn, ctx.now())) return LEAVE;
      Object.assign(w, { taken: true, lastBeat: ctx.now() });
      safely(ctx, 'refresh delivery', () => refreshDelivery(ctx, w.session, capability));
      row = readWaiterRow(db, w.session);
      if (!row) return LEAVE;
    }
    if (row.waiter_pid !== me || !isCurrent(row, turn)) return LEAVE;
    if (ctx.now() - w.lastBeat >= opts.refreshMs) {
      refreshWaiterSlot(db, w.session, me, ctx.now());
      w.lastBeat = ctx.now();
    }
    if (row.ended_at !== null) return null; // swept while asleep: wait for the revive (the claim refuses too; this skips planning)
    const plan = planDoorbellWake(ctx, row);
    if (!plan) return null;
    const claim = commitDoorbellWake(ctx, w.session, me, turn, plan);
    if (claim.status === 'leave') return LEAVE;
    return claim.status === 'woken' ? { wake: doorbellText(row.name, claim.messages) } : null;
  } catch (e) {
    ctx.log.debug('doorbell check failed; next check', { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** The turn this doorbell waits after; null when it has none to wait after. */
function turnOf(payload: StopPayload | SessionStartPayload): WaiterTurn | null {
  if (payload.hook_event_name === 'Stop') {
    return payload.prompt_id === undefined ? null : { promptId: payload.prompt_id, stopHookActive: payload.stop_hook_active === true };
  }
  // A compaction happens inside a session that has had its turns.
  return payload.source === 'compact' ? null : { promptId: null, stopHookActive: false };
}

/** Wait for a session that just opened to join the hub (its MCP server starts beside this hook); null when it doesn't. */
async function joined(ctx: HubContext, claude: Pid, opts: DoorbellOptions): Promise<HarnessSession | null> {
  const look = () => {
    try {
      return ctx.isPidAlive(claude) ? findSessionByHarness(ctx, 'claude-code', claude) : LEAVE;
    } catch (e) {
      ctx.log.debug('doorbell: could not look for the session; next check', { error: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };
  const found = await pollUntil(ctx.db(), look, { timeoutMs: opts.joinMs, clock: opts.clock, ...(opts.pollMs === undefined ? {} : { pollMs: opts.pollMs }) });
  return found === LEAVE ? null : found;
}

export async function doorbell(call: ClaudeHookCall<StopPayload | SessionStartPayload>, opts: DoorbellOptions = DOORBELL_DEFAULTS): Promise<HookWake | null> {
  const { payload, ctx, harnessPid } = call;
  const turn = turnOf(payload);
  if (payload.agent_id !== undefined || !ctx || harnessPid === null || turn === null) return null;
  const session = call.session ?? (turn.promptId === null ? await joined(ctx, harnessPid, opts) : null);
  if (!session) return null;
  if (payload.hook_event_name === 'SessionStart') followTitle(ctx, session.agent, payload);
  const capability = claudeCapability(session.agent.harness_version);
  if (!supportsDelivery(capability, 'idle-wake')) return null;
  const w: Watch = { session: session.agent.session_id, taken: false, lastBeat: 0 };
  // Dispatch records this for a session it found; this one joined since. Without it the level stays `pull`.
  if (!call.session) safely(ctx, 'record the hook run', () => noteHookRan(ctx, w.session, capability));

  await opts.clock.sleep(opts.settleMs);
  try {
    const outcome = await pollUntil(ctx.db(), () => check(ctx, w, turn, harnessPid, capability, opts), {
      timeoutMs: opts.lifetimeMs,
      clock: opts.clock,
      ...(opts.pollMs === undefined ? {} : { pollMs: opts.pollMs }),
    });
    return outcome === null || outcome === LEAVE ? null : outcome;
  } finally {
    if (w.taken) {
      safely(ctx, 'leave the slot', () => leaveWaiterSlot(ctx.db(), w.session, ctx.pid));
      safely(ctx, 'refresh delivery', () => refreshDelivery(ctx, w.session, capability));
    }
  }
}
