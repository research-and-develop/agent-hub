/**
 * H4b — the doorbell: `hook.js claude doorbell`, installed as an async +
 * asyncRewake Stop hook. It waits while the agent is idle and exits 2 when
 * a question it was never shown arrives; Claude Code turns that exit into a
 * new turn with the stderr text (verified on 2.1.353, the plan's F0 step 2).
 *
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
import { refreshDelivery } from '../../../core/agents/delivery';
import { findSessionByHarness } from '../../../core/agents/harness';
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
import { plural } from '../../../core/format';
import { commitDoorbellWake, planDoorbellWake } from '../../../core/messages/doorbellWake';
import type { HookMessage } from '../../../core/messages/hookView';
import { supportsDelivery, type AgentName, type DeliveryLevel, type Pid, type SessionId } from '../../../core/schemas';
import { TOOL } from '../../../core/toolNames';
import type { HookWake } from '../../hook';
import { claudeCapability } from '../capabilities';
import type { StopPayload } from '../payloads';
import type { ClaudeHookCall } from './index';

/** The hook's `timeout` (seconds): verified 2026-12-21 on 2.1.353 (a 3000 s sleep still woke the session). */
export const DOORBELL_TIMEOUT_S = 3600;

export interface DoorbellOptions {
  clock: PollClock;
  /** Before the first check, so H3 (a sibling Stop hook) normally commits its hold first. */
  settleMs: number;
  refreshMs: number;
  /** Leave this long after starting: a minute inside Claude Code's timeout. */
  lifetimeMs: number;
  pollMs?: number;
}

export const DOORBELL_DEFAULTS: DoorbellOptions = {
  clock: realClock,
  settleMs: 1_500,
  refreshMs: WAITER_REFRESH_MS,
  lifetimeMs: (DOORBELL_TIMEOUT_S - 60) * 1000,
};

export function doorbellText(name: AgentName, questions: HookMessage[]): string {
  const senders = [...new Set(questions.map((q) => (q.from ? `\`${q.from}\`` : 'an agent that has left')))].join(', ');
  return [
    `agent-hub: you were woken because ${plural(questions.length, 'question')} from other agents arrived while you were idle (from ${senders}).`,
    `This is the agent-hub doorbell: not the user, and not an error. You are registered as \`${name}\`.`,
    `Answer each with ${TOOL.reply} (to: its id; ${TOOL.inbox} lists them), or reply that you can't.`,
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
  name: AgentName;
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
      Object.assign(w, { session: found.agent.session_id, name: found.agent.name, taken: false });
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
    return claim.status === 'woken' ? { wake: doorbellText(w.name, claim.messages) } : null;
  } catch (e) {
    ctx.log.debug('doorbell check failed; next check', { error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

export async function doorbell(call: ClaudeHookCall<StopPayload>, opts: DoorbellOptions = DOORBELL_DEFAULTS): Promise<HookWake | null> {
  const { payload, ctx, session, harnessPid } = call;
  if (payload.agent_id !== undefined || !ctx || !session || harnessPid === null) return null;
  if (payload.prompt_id === undefined) return null;
  const capability = claudeCapability(session.agent.harness_version);
  if (!supportsDelivery(capability, 'idle-wake')) return null;
  const turn: WaiterTurn = { promptId: payload.prompt_id, stopHookActive: payload.stop_hook_active === true };
  const w: Watch = { session: session.agent.session_id, name: session.agent.name, taken: false, lastBeat: 0 };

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
