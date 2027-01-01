/**
 * The idle waker: when a question, or an answer the agent asked for, arrives after
 * its turn ended, it starts a new turn in the thread with `codex queue`. It lives
 * in the thread's own MCP server and learns from the hook calls when the thread is
 * idle.
 *
 * - An allowed Stop starts a **wait** (`shared/waiting.ts`: the slot, what wakes, the
 *   pause after a failure and the limit); any other call of the thread ends it.
 * - A command that failed gives its claim back and is tried again; one that timed
 *   out may have worked, so its claim stays spent.
 * - After an interrupt or a failed turn no Stop comes, so nothing waits: Codex
 *   would not start a queued message then either.
 * - Nothing here throws or rejects into the server.
 */
import type { HubContext } from '../../core/context';
import { supportsDelivery, type PromptId, type SessionId } from '../../core/schemas';
import { WAITING_DEFAULTS, createWaiting, type WaitingOptions, type Woken } from '../shared/waiting';
import { wakeText } from '../shared/wakeText';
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

export interface WakerOptions extends WaitingOptions {
  commandTimeoutMs: number;
  find: (env: NodeJS.ProcessEnv) => string | null;
  run: (exe: string, args: readonly string[], opts: { env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<CodexRun>;
}

const DEFAULTS: WakerOptions = { ...WAITING_DEFAULTS, commandTimeoutMs: 30_000, find: findCodex, run: runCodex };

export function createCodexWaker(ctx: HubContext, options: Partial<WakerOptions> = {}): CodexWaker {
  const opts = { ...DEFAULTS, ...options };
  const capability = () => codexCapability(ctx.session.harness?.version ?? null);
  const waiting = createWaiting(ctx, capability, opts);
  let ended = new AbortController();

  /** Start the turn. True: nothing left to do for this wait. */
  async function wake(session: SessionId, exe: string, { messages, receipt }: Woken): Promise<boolean> {
    const run = await opts.run(exe, ['queue', '--thread', session, '--message', wakeText(messages)], { env: ctx.env, timeoutMs: opts.commandTimeoutMs });
    if (run.kind === 'exited' && run.status === 0) {
      waiting.worked();
      return true;
    }
    waiting.failed(session, run.kind === 'exited' ? receipt : null);
    const givenUp = waiting.givenUp();
    ctx.log.warn(givenUp ? 'could not wake this Codex session; not trying again' : 'could not wake this Codex session; trying again', { failures: waiting.failures(), ...run });
    return givenUp;
  }

  /** One wait, from a turn's end to the next turn. Never rejects. */
  async function live(session: SessionId, exe: string, turn: PromptId, stopHookActive: boolean, signal: AbortSignal): Promise<void> {
    const wait = waiting.start({ session, turn: { promptId: turn, stopHookActive }, signal });
    try {
      for (let found = await wait.next(); found.status === 'woken'; found = await wait.next()) {
        if (await wake(session, exe, found)) break;
      }
    } catch (e) {
      ctx.log.warn('the waker stopped', { error: e instanceof Error ? e.message : String(e) });
    }
    wait.leave();
  }

  const busy = () => ended.abort();
  return {
    busy,
    turnEnded(turn, stopHookActive) {
      busy();
      const session = ctx.session.id;
      if (waiting.givenUp() || session === null || !supportsDelivery(capability(), 'idle-wake')) return;
      const exe = opts.find(ctx.env);
      if (exe === null) return ctx.log.debug('waker: no `codex` to wake this session with');
      ended = new AbortController();
      void live(session, exe, turn, stopHookActive, ended.signal);
    },
  };
}

/** With `--no-wake` in the server's arguments (`hub install codex --no-doorbell`) an idle session is left alone. */
export const wakerFor = (ctx: HubContext, args: readonly string[]): CodexWaker => (args.includes(NO_WAKE) ? NO_WAKER : createCodexWaker(ctx));
