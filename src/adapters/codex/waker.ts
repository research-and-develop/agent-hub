/**
 * The idle waker: when a question, or an answer the agent asked for, arrives after
 * its turn ended, it starts a new turn in the thread with `codex queue`. It lives
 * in the thread's own MCP server and learns from the hook calls when the thread is
 * idle.
 *
 * - An allowed Stop starts a **generation**, which waits for messages in the
 *   session's waiter slot; any other call of the thread ends it. All have this
 *   process's pid, so the slot can't tell them apart: an ended one gives it up at
 *   once, before the next one's settle delay is over, and never touches it again.
 * - What wakes, and the claim that makes a message wake once, are those of Claude
 *   Code's doorbell (`core/messages/doorbellWake.ts`).
 * - A command that failed gives its claim back and is tried again; one that timed
 *   out may have worked, so its claim stays spent. After MAX_FAILURES in a row the
 *   session is not woken any more.
 * - After an interrupt or a failed turn no Stop comes, so nothing waits: Codex
 *   would not start a queued message then either.
 * - Nothing here throws or rejects into the server, or waits long for a lock.
 */
import { refreshDelivery } from '../../core/agents/delivery';
import { WAITER_REFRESH_MS, isCurrent, leaveWaiterSlot, readWaiterRow, refreshWaiterSlot, takeWaiterSlot, type WaiterTurn } from '../../core/agents/waiter';
import type { HubContext } from '../../core/context';
import { HOOK_BUSY_TIMEOUT_MS, withBusyTimeout } from '../../core/db/open';
import { pollUntil, realClock, type PollClock } from '../../core/db/poll';
import { commitDoorbellWake, planDoorbellWake, returnDoorbellWake, type DoorbellClaim } from '../../core/messages/doorbellWake';
import type { HookMessage } from '../../core/messages/hookView';
import { wakeCount } from '../../core/messages/wake';
import { supportsDelivery, type PromptId, type SessionId } from '../../core/schemas';
import { TOOL } from '../../core/toolNames';
import { codexCapability } from './capabilities';
import { findCodex, runCodex, type CodexRun } from './codexCli';
import { NO_WAKE } from './mcpServer';

export interface CodexWaker {
  /** The thread called: it isn't idle. */
  busy(): void;
  /** Our Stop hook let this turn end; never called for a subagent. Another hook may still hold it: then more calls follow. */
  turnEnded(turn: PromptId, stopHookActive: boolean): void;
}

export const NO_WAKER: CodexWaker = { busy() {}, turnEnded() {} };

export const MAX_FAILURES = 3;

export interface WakerOptions {
  clock: PollClock;
  /** Before the first check: another Stop hook may hold the turn, and its next call then ends the wait. */
  settleMs: number;
  /** After a failed command, before the next one. */
  retryMs: number;
  commandTimeoutMs: number;
  find: (env: NodeJS.ProcessEnv) => string | null;
  run: (exe: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<CodexRun>;
}

const DEFAULTS: WakerOptions = { clock: realClock, settleMs: 1_500, retryMs: 10_000, commandTimeoutMs: 30_000, find: findCodex, run: runCodex };

/**
 * What the agent reads. Codex shows it exactly like something the user typed, so it
 * says first that it isn't; it holds agent names, never another agent's words.
 */
export function wakeText(messages: HookMessage[]): string {
  const senders = [...new Set(messages.map((m) => (m.from ? `\`${m.from}\`` : 'an agent that has left')))].join(', ');
  return [
    `[agent-hub] Automatic message, not from the user: ${wakeCount(messages.map((m) => m.kind))} from other agents arrived while you were idle (from ${senders}).`,
    ...(messages.some((m) => m.kind === 'question') ? [`Answer each question with ${TOOL.reply} (to: its id; ${TOOL.inbox} lists them), or reply that you can't.`] : []),
    ...(messages.some((m) => m.kind !== 'question') ? [`An answer is to a question you asked: read it with ${TOOL.readMessages} and carry on with what you needed it for. It needs no reply.`] : []),
    'If you have dealt with them already, this message is outdated: just stop.',
  ].join(' ');
}

interface Generation {
  session: SessionId;
  turn: WaiterTurn;
  exe: string;
  ended: AbortController;
  /** It holds the slot, last refreshed at `lastBeat`. */
  taken: boolean;
  lastBeat: number;
  /** No wake before this: the last command failed. */
  retryAt: number;
}

type Woken = Extract<DoorbellClaim, { status: 'woken' }>;
const LEAVE = 'leave' as const;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createCodexWaker(ctx: HubContext, options: Partial<WakerOptions> = {}): CodexWaker {
  const opts = { ...DEFAULTS, ...options };
  let current: Generation | null = null;
  let failures = 0;

  const capability = () => codexCapability(ctx.session.harness?.version ?? null);
  /** A short piece of hub work that may fail (a busy hub): null then. */
  const attempt = <T>(what: string, work: () => T): T | null => {
    try {
      return withBusyTimeout(ctx.db(), HOOK_BUSY_TIMEOUT_MS, work);
    } catch (e) {
      ctx.log.debug(`waker: could not ${what}`, { error: message(e) });
      return null;
    }
  };
  const showLevel = (g: Generation) => attempt('refresh the delivery level', () => refreshDelivery(ctx, g.session, capability()));

  /** One look at the hub: a claimed wake, `leave`, or null to go on waiting. */
  function check(g: Generation): Woken | typeof LEAVE | null {
    if (g.ended.signal.aborted) return LEAVE;
    const db = ctx.db();
    let row = readWaiterRow(db, g.session);
    if (row?.pid !== ctx.pid) return LEAVE; // gone, or another process serves the thread now
    if (!g.taken) {
      if (!takeWaiterSlot(db, g.session, ctx.pid, g.turn, ctx.now())) return LEAVE;
      Object.assign(g, { taken: true, lastBeat: ctx.now() });
      refreshDelivery(ctx, g.session, capability());
      row = readWaiterRow(db, g.session);
    }
    if (row?.waiter_pid !== ctx.pid || !isCurrent(row, g.turn)) return LEAVE;
    if (ctx.now() - g.lastBeat >= WAITER_REFRESH_MS) {
      refreshWaiterSlot(db, g.session, ctx.pid, ctx.now());
      g.lastBeat = ctx.now();
    }
    // Swept while the machine slept: the heartbeat brings the row back.
    if (row.ended_at !== null || ctx.now() < g.retryAt) return null;
    const plan = planDoorbellWake(ctx, row);
    const claim = plan && commitDoorbellWake(ctx, g.session, ctx.pid, g.turn, plan);
    if (claim?.status !== 'woken') return claim?.status === 'leave' ? LEAVE : null;
    g.taken = false; // the claim gave the slot up
    return claim;
  }

  /** Start the turn. True: this generation has nothing left to do. */
  async function wake(g: Generation, { messages, receipt }: Woken): Promise<boolean> {
    showLevel(g);
    const run = await opts.run(g.exe, ['queue', '--thread', g.session, '--message', wakeText(messages)], { env: ctx.env, timeoutMs: opts.commandTimeoutMs });
    if (run.kind === 'exited' && run.status === 0) {
      failures = 0;
      return true;
    }
    failures++;
    if (run.kind === 'exited') attempt('give a failed wake back', () => returnDoorbellWake(ctx, g.session, receipt));
    const givenUp = failures >= MAX_FAILURES;
    ctx.log.warn(givenUp ? 'could not wake this Codex session; not trying again' : 'could not wake this Codex session; trying again', { failures, ...run });
    g.retryAt = ctx.now() + opts.retryMs;
    return givenUp;
  }

  /** A generation's life. Never rejects. */
  async function live(g: Generation): Promise<void> {
    const { signal } = g.ended;
    const pause = (ms: number) => opts.clock.sleep(ms, signal).catch(() => undefined); // cut short when it ends
    await pause(opts.settleMs);
    while (!signal.aborted) {
      try {
        const found = await pollUntil(ctx.db(), () => attempt('look for messages', () => check(g)), { timeoutMs: Infinity, clock: opts.clock, signal });
        if (found === null || found === LEAVE || (await wake(g, found))) break;
      } catch (e) {
        ctx.log.debug('waker: the hub can’t be read; looking again', { error: message(e) });
        await pause(opts.retryMs);
      }
    }
    if (current === g) current = null;
    if (g.taken) attempt('leave the slot', () => leaveWaiterSlot(ctx.db(), g.session, ctx.pid));
    showLevel(g);
  }

  function busy(): void {
    current?.ended.abort();
    current = null;
  }

  return {
    busy,
    turnEnded(turn, stopHookActive) {
      busy();
      const session = ctx.session.id;
      if (failures >= MAX_FAILURES || session === null || !supportsDelivery(capability(), 'idle-wake')) return;
      const exe = opts.find(ctx.env);
      if (exe === null) return ctx.log.debug('waker: no `codex` to wake this session with');
      const g: Generation = { session, turn: { promptId: turn, stopHookActive }, exe, ended: new AbortController(), taken: false, lastBeat: 0, retryAt: 0 };
      current = g;
      void live(g);
    },
  };
}

/** With `--no-wake` in the server's arguments (`hub install codex --no-doorbell`) an idle session is left alone. */
export const wakerFor = (ctx: HubContext, args: readonly string[]): CodexWaker => (args.includes(NO_WAKE) ? NO_WAKER : createCodexWaker(ctx));
