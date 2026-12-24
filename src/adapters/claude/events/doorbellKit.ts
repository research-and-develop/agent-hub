/**
 * Test kit for the doorbell (imported by tests only): a registered Claude
 * Code session on a shared hub, an asker, and doorbells driven by a stepped
 * clock, so a test can act between the doorbell's checks exactly like
 * another process would.
 */
import { findSessionByHarness } from '../../../core/agents/harness';
import { noteHookRan } from '../../../core/agents/delivery';
import { registerAgent } from '../../../core/agents/register';
import type { HubContext } from '../../../core/context';
import type { PollClock } from '../../../core/db/poll';
import { sendMessage } from '../../../core/messages/send';
import { HarnessVersion, Pid, RegisterInput, SendMessageInput, type SessionId } from '../../../core/schemas';
import type { TestContextOptions, sharedHub } from '../../../core/testContext';
import type { HookWake } from '../../hook';
import { ClaudePayload, type SessionStartPayload, type StopPayload, type UserPromptSubmitPayload } from '../payloads';
import { doorbell, type DoorbellOptions } from './doorbell';
import type { ClaudeHookCall } from './index';

export const CLAUDE = Pid.parse(777);
export const LIFETIME_MS = 60_000;
export const JOIN_MS = 20_000;

type Hub = ReturnType<typeof sharedHub>;

type AgentOpts = Omit<TestContextOptions, 'dbPath' | 'clock'>;

/** `worker` is the Claude Code session; `workerOpts` places it (e.g. `{ project: null }`: outside any repo). */
export function doorbellKit(hub: Hub, version = '2.1.353', workerOpts: AgentOpts = {}) {
  const dead = new Set<number>();
  const isPidAlive = (p: number) => !dead.has(p);
  const agent = (over: AgentOpts = {}) => hub.agent({ isPidAlive, ...over });

  const mcp = agent(workerOpts);
  mcp.session.clientKind = 'claude-code';
  mcp.session.harness = { kind: 'claude-code', pid: CLAUDE, version: HarnessVersion.parse(version) };
  const me: SessionId = registerAgent(mcp, RegisterInput.parse({ name: 'worker', task: 't' })).agent.session_id;
  noteHookRan(mcp, me, 'idle-wake'); // hooks ran: delivery can rise above pull
  const asker = agent();
  registerAgent(asker, RegisterInput.parse({ name: 'asker', task: 't' }));

  const ask = (body: string) =>
    sendMessage(asker, SendMessageInput.parse({ to: 'worker', kind: 'question', body })).messageId;

  const stopPayload = (over: Record<string, unknown> = {}): StopPayload => {
    const p = ClaudePayload.parse({ hook_event_name: 'Stop', cwd: 'C:\\work\\repo', stop_hook_active: false, prompt_id: 'p1', ...over });
    if (p.hook_event_name !== 'Stop') throw new Error('stop payload expected');
    return p;
  };

  const startPayload = (source = 'startup', session_title?: string): SessionStartPayload => {
    const p = ClaudePayload.parse({ hook_event_name: 'SessionStart', cwd: 'C:\\work\\repo', source, session_title });
    if (p.hook_event_name !== 'SessionStart') throw new Error('session start payload expected');
    return p;
  };

  /** The UserPromptSubmit of a new turn. */
  const prompt = (prompt_id: string): UserPromptSubmitPayload => {
    const p = ClaudePayload.parse({ hook_event_name: 'UserPromptSubmit', cwd: 'C:\\work\\repo', prompt_id });
    if (p.hook_event_name !== 'UserPromptSubmit') throw new Error('prompt payload expected');
    return p;
  };

  const call = <P extends ClaudePayload>(payload: P, ctx: HubContext): ClaudeHookCall<P> => ({
    payload,
    ctx,
    noHub: null,
    env: {},
    session: findSessionByHarness(ctx, 'claude-code', CLAUDE),
    harnessPid: CLAUDE,
  });

  /** A doorbell process: its own connection; `step()` lets it run to its next sleep. */
  function start(over: { payload?: StopPayload | SessionStartPayload; ctx?: HubContext; opts?: Partial<DoorbellOptions> } = {}) {
    const ctx = over.ctx ?? agent();
    let pending: { ms: number; resolve: () => void } | null = null;
    let sleeps = 0;
    const clock: PollClock = {
      now: () => hub.clock.t,
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          sleeps++;
          pending = { ms, resolve };
        }),
    };
    let done = false;
    let result: HookWake | null = null;
    const opts: DoorbellOptions = { clock, settleMs: 1_500, refreshMs: 30_000, lifetimeMs: LIFETIME_MS, joinMs: JOIN_MS, pollMs: 1_000, ...over.opts };
    const running = doorbell(call(over.payload ?? stopPayload(), ctx), opts).then((r) => {
      done = true;
      result = r;
    });
    const settle = async () => {
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
    };
    return {
      ctx,
      running,
      get done() {
        return done;
      },
      get result() {
        return result;
      },
      get sleeps() {
        return sleeps;
      },
      /** Resolve `n` sleeps (advancing the shared clock by each), letting the doorbell run between them. */
      async step(n = 1) {
        for (let i = 0; i < n && !done; i++) {
          await settle();
          const p: { ms: number; resolve: () => void } | null = pending;
          if (!p) break;
          pending = null;
          hub.clock.advance(p.ms);
          p.resolve();
        }
        await settle();
      },
    };
  }

  const row = () =>
    mcp.db().prepare('SELECT waiter_pid, waiter_seen_at, delivery, nudged_upto, stop_held_upto, ended_at FROM agents WHERE session_id = ?').get(me);
  const notified = (id: string) => mcp.db().prepare('SELECT notified_at FROM messages WHERE id = ?').get(id);

  return { dead, isPidAlive, agent, mcp, me, asker, ask, stopPayload, startPayload, prompt, call, start, row, notified };
}
