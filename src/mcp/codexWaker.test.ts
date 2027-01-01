/**
 * The idle waker behind the real MCP server: hook calls as a real Codex sent them,
 * a clock the test steps, and a `codex queue` that only records its arguments.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CodexRun } from '../adapters/codex/codexCli';
import { NO_WAKER, createCodexWaker, wakerFor } from '../adapters/codex/waker';
import { MAX_FAILURES } from '../adapters/shared/waiting';
import { WAITER_FRESH_MS } from '../core/agents/delivery';
import { heartbeat } from '../core/agents/heartbeat';
import { sweepDeadSessions } from '../core/agents/liveness';
import type { HubContext } from '../core/context';
import type { PollClock } from '../core/db/poll';
import { WAKES_PER_SENDER_PER_HOUR } from '../core/messages/wake';
import { newSessionId } from '../core/schemas';
import { sharedHub } from '../core/testContext';
import { CODEX_HOOK } from './codexHook';
import { connectTestClient } from './testClient';

const FIXTURES = path.join(import.meta.dirname, '../adapters/codex/fixtures/0.179.0');
const read = (file: string) => JSON.parse(readFileSync(path.join(FIXTURES, `${file}.json`), 'utf8'));
type Call = { arguments: Record<string, unknown>; _meta: Record<string, unknown> };
const CLIENT = read('initialize').clientInfo as { name: string; version: string };
const ROOT_META = (read('model-call') as Call)._meta;
const ROOT = String(ROOT_META.threadId);
const OPENING = '[agent-hub] Automatic message, not from the user: ';
const OK: CodexRun = { kind: 'exited', status: 0, output: '' };
const FAILED: CodexRun = { kind: 'exited', status: 1, output: 'no such thread' };
const TIMEOUT: CodexRun = { kind: 'timeout' };
const PROMPT = 'user-prompt-submit';
const TOOL_USE = 'post-tool-use.apply-patch';

let hub = sharedHub();
let sleeping: { at: number; wake: () => void }[] = [];
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  sleeping = [];
  dead.clear();
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
const clock: PollClock = {
  now: () => hub.clock.t,
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      const me = { at: hub.clock.t + ms, wake: resolve };
      const leave = () => {
        sleeping = sleeping.filter((s) => s !== me);
        reject(new Error('aborted'));
      };
      if (signal?.aborted) return leave();
      signal?.addEventListener('abort', leave, { once: true });
      sleeping.push(me);
    }),
};
/** Let `ms` pass: every sleep that ends in it ends at its own time. */
async function pass(ms: number): Promise<void> {
  const end = hub.clock.t + ms;
  await flush();
  for (;;) {
    const next = sleeping.filter((s) => s.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    sleeping = sleeping.filter((s) => s !== next);
    hub.clock.t = Math.max(hub.clock.t, next.at);
    next.wake();
    await flush();
  }
  hub.clock.t = end;
}

const process_ = () => hub.agent({ defaultNames: true, project: 'D:\\dev\\x', isPidAlive: (p) => !dead.has(p) });

interface Setup {
  /** What each command ends with, in order; then OK. */
  runs?: (CodexRun | Promise<CodexRun>)[];
  codex?: string | null;
  idle?: boolean;
  client?: typeof CLIENT;
}

/** The thread's process, named `api`, after its first turn ended (unless `idle: false`), and another agent. */
async function thread({ runs = [], codex = 'C:\\codex.exe', idle = true, client: info = CLIENT }: Setup = {}) {
  const ctx = process_();
  const commands: string[][] = [];
  const results = [...runs];
  const waker = createCodexWaker(ctx, {
    clock,
    find: () => codex,
    run: (exe, args) => {
      commands.push([exe, ...args]);
      return Promise.resolve(results.shift() ?? OK);
    },
  });
  const client = await connectTestClient(ctx, info, { waker });
  let turn = 1;
  const hook = async (name: string, args: Record<string, unknown> = {}) => {
    const call = read(name) as Call;
    const { content } = await client.callTool(CODEX_HOOK, { ...call.arguments, turn_id: `t${turn}`, ...args }, call._meta);
    return content[0] ? (JSON.parse(content[0].text) as Record<string, unknown>) : null;
  };
  const tool = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool(name, args, ROOT_META)).content[0]?.text ?? '';
  const prompt = () => (turn++, hook(PROMPT));
  await tool('hub_register', { name: 'api', task: 'the api' });

  const otherCtx = process_();
  const other = await connectTestClient(otherCtx, CLIENT);
  const id = newSessionId();
  const say = async (name: string, args: Record<string, unknown>) => {
    const r = await other.callTool(name, args, { threadId: id, sessionId: id, callId: 'o' });
    expect(r.isError, r.content[0]?.text).toBeUndefined();
    return r.content[0]?.text ?? '';
  };
  await say('hub_register', { name: 'asker', task: 'asks' });
  const ask = (body = 'SECRET WORDS?', over: Record<string, unknown> = {}) => say('hub_send', { to: 'api', kind: 'question', body, ...over });

  const row = () => ctx.db().prepare('SELECT waiter_pid, waiter_seen_at, delivery FROM agents WHERE session_id = ?').get(ROOT) as { waiter_pid: number | null; waiter_seen_at: number; delivery: string };
  const waits = () => row().waiter_pid === ctx.pid && row().delivery === 'idle-wake' && hub.clock.t - row().waiter_seen_at < WAITER_FRESH_MS;
  const asleep = () => row().waiter_pid === null && row().delivery === 'turn-end';
  /** Time in which both processes send their heartbeats. */
  const live = async (ms: number) => {
    for (let left = ms; left > 0; left -= 20_000) {
      await pass(Math.min(left, 20_000));
      for (const c of [ctx, otherCtx]) heartbeat(c);
    }
  };
  if (idle) {
    await hook('stop');
    await pass(2_000);
    expect(waits()).toBe(true);
  }
  return { ctx, otherCtx, client, commands, hook, tool, prompt, say, ask, row, waits, asleep, live };
}

describe('a wake', () => {
  it('one question, one command: the thread’s id and a text of our own', async () => {
    const t = await thread();
    expect(await t.ask()).toMatch(/woken for it if idle/);
    await t.live(3_600_000);
    expect(t.commands).toEqual([['C:\\codex.exe', 'queue', '--thread', ROOT, '--message', expect.any(String)]]);
    const text = t.commands[0]?.at(-1) ?? '';
    expect(text).toBe(
      `${OPENING}1 question from other agents arrived while you were idle (from \`asker\`). ` +
        "Answer each question with hub_reply (to: its id; hub_inbox lists them), or reply that you can't. " +
        'If you have dealt with them already, this message is outdated: just stop.',
    );
    expect(t.asleep()).toBe(true);
  });

  it('two questions, one command', async () => {
    const t = await thread();
    await t.ask('a?');
    await t.ask('b?');
    await t.live(60_000);
    expect(t.commands).toHaveLength(1);
    expect(t.commands[0]?.at(-1)).toContain('2 questions from other agents');
  });

  it('an answer to a question of its own', async () => {
    const t = await thread({ idle: false });
    const { messageId } = JSON.parse(await t.tool('hub_send', { to: 'asker', kind: 'question', body: 'yours?' })) as { messageId: string };
    await t.hook('stop');
    await pass(2_000);
    await t.say('hub_reply', { to: messageId, body: 'SECRET WORDS' });
    await t.live(60_000);
    expect(t.commands).toHaveLength(1);
    expect(t.commands[0]?.at(-1)).toMatch(/1 answer .*read it with hub_read_messages.*needs no reply/);
    expect(t.commands[0]?.at(-1)).not.toMatch(/SECRET|hub_reply/);
  });

  it('two in a row, where the woken turn makes no call but its prompt and its Stop', async () => {
    const t = await thread();
    for (const n of [1, 2]) {
      await t.ask(`q${n}?`);
      await t.live(10_000);
      expect(t.commands).toHaveLength(n);
      await t.prompt();
      expect(await t.hook('stop')).toBeNull(); // the wake already spoke of it: not held again
      await pass(2_000);
      expect(t.waits()).toBe(true);
    }
  });

  it('after hours of waiting, with the level shown all along', async () => {
    const t = await thread();
    await t.live(3 * 3_600_000);
    expect(t.waits()).toBe(true);
    expect(await t.ask()).toMatch(/woken for it if idle/);
    await t.live(10_000);
    expect(t.commands).toHaveLength(1);
  });

  it('after the machine slept and the session was swept: once its heartbeat is back', async () => {
    const t = await thread();
    hub.clock.advance(3_600_000);
    heartbeat(t.otherCtx);
    sweepDeadSessions(t.otherCtx);
    await pass(10_000);
    expect(t.commands).toEqual([]);
    heartbeat(t.ctx);
    await t.ask();
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });
});

describe('no wake', () => {
  it('for a notice', async () => {
    const t = await thread();
    await t.ask('fyi', { kind: 'notice' });
    await t.live(60_000);
    expect(t.commands).toEqual([]);
    expect(t.waits()).toBe(true);
  });

  it('for a question nobody waits on any more, or whose sender has gone', async () => {
    const t = await thread({ idle: false });
    await t.ask('late?', { wait: '30s' });
    await t.live(40_000);
    expect(await t.hook('stop')).toBeNull();
    await t.live(20_000);
    expect(t.commands).toEqual([]);
    await t.prompt();
    await t.ask('gone?');
    dead.add(t.otherCtx.pid);
    expect(await t.hook('stop')).toBeNull();
    await pass(20_000);
    expect(t.commands).toEqual([]);
  });

  it('over the sender’s hourly limit', async () => {
    const t = await thread();
    for (let i = 0; i <= WAKES_PER_SENDER_PER_HOUR; i++) {
      await t.ask(`q${i}?`);
      await t.live(10_000);
      await t.prompt();
      await t.hook('stop', { stop_hook_active: true });
      await pass(2_000);
    }
    expect(t.commands).toHaveLength(WAKES_PER_SENDER_PER_HOUR);
  });

  it('with `--no-wake`, or without a `codex` to run; others see `turn-end`', async () => {
    const ctx = process_();
    expect(wakerFor(ctx, ['--no-wake'])).toBe(NO_WAKER);
    expect(wakerFor(ctx, [])).not.toBe(NO_WAKER);
    const t = await thread({ codex: null, idle: false });
    await t.hook('stop');
    await pass(2_000);
    expect(t.asleep()).toBe(true);
    expect(await t.ask()).toMatch(/can't be woken now/);
    await t.live(60_000);
    expect(t.commands).toEqual([]);
  });

  it('by a subagent’s process: it leaves its main agent’s slot alone', async () => {
    const t = await thread();
    const commands: unknown[] = [];
    const ctx = process_();
    const waker = createCodexWaker(ctx, { clock, find: () => 'codex', run: (...a) => (commands.push(a), Promise.resolve(OK)) });
    const sub = await connectTestClient(ctx, CLIENT, { waker });
    const call = read('subagent.post-tool-use.apply-patch') as Call;
    await sub.callTool(CODEX_HOOK, { ...call.arguments, event: 'Stop' }, call._meta);
    await pass(5_000);
    expect(t.waits()).toBe(true);
    await t.ask();
    await t.live(20_000);
    expect([commands.length, t.commands.length]).toEqual([0, 1]);
  });
});

describe('when the thread is not idle', () => {
  it('right after a Stop it first waits a moment', async () => {
    const t = await thread({ idle: false });
    await t.hook('stop');
    await t.ask();
    await pass(1_400);
    expect(t.commands).toEqual([]);
    await pass(200);
    expect(t.commands).toHaveLength(1);
  });

  it.each([
    ['a prompt, then an interrupt or a failed turn (no Stop comes)', (t: Awaited<ReturnType<typeof thread>>) => t.prompt()],
    ['a tool call', (t: Awaited<ReturnType<typeof thread>>) => t.hook(TOOL_USE)],
    ['a model’s call of one of our tools', (t: Awaited<ReturnType<typeof thread>>) => t.tool('hub_list_agents')],
  ])('%s: it stops waiting and says so', async (_name, act) => {
    const t = await thread();
    await act(t);
    await flush();
    expect(t.asleep()).toBe(true);
    await t.ask();
    await t.live(60_000);
    expect(t.commands).toEqual([]);
  });

  it('Stop, call, Stop: one waiter, in the slot, and one command', async () => {
    const t = await thread();
    await t.hook(TOOL_USE);
    await t.hook('stop');
    await t.hook(TOOL_USE);
    await t.hook('stop');
    await pass(2_000);
    expect(t.waits()).toBe(true);
    expect(sleeping).toHaveLength(1);
    await t.ask();
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });

  it('two Stops without a call between them leave nothing behind once a prompt comes', async () => {
    const t = await thread();
    await t.hook('stop', { stop_hook_active: true });
    await pass(2_000);
    expect(t.waits()).toBe(true);
    await t.prompt();
    await flush();
    expect(sleeping).toEqual([]);
    expect(t.asleep()).toBe(true);
  });

  it('after a Stop we held ourselves, it waits from the one that follows', async () => {
    const t = await thread({ idle: false });
    await t.ask('held?');
    expect(await t.hook('stop')).toMatchObject({ decision: 'block' });
    await pass(5_000);
    expect(t.asleep()).toBe(true);
    await t.hook('stop', { stop_hook_active: true });
    await t.live(20_000);
    expect(t.waits()).toBe(true);
    expect(t.commands).toEqual([]); // it was held for that one
    await t.ask('newer?');
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });

  it('another Stop hook goes on with the turn: no command before the Stop that follows', async () => {
    const t = await thread({ idle: false });
    await t.hook('stop');
    await pass(500);
    await t.hook(TOOL_USE);
    await t.ask();
    await t.live(20_000);
    expect(t.commands).toEqual([]);
    await t.hook('stop', { stop_hook_active: true });
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });

  it('a turn that starts between looking and claiming cancels the wake', async () => {
    const t = await thread();
    await t.ask();
    const alive = vi.spyOn(t.ctx, 'isPidAlive').mockImplementationOnce(() => {
      t.otherCtx.db().prepare("UPDATE agents SET turn_id = 'newer' WHERE session_id = ?").run(ROOT);
      return true;
    });
    await t.live(20_000);
    expect(alive).toHaveBeenCalled();
    expect(t.commands).toEqual([]);
    expect(t.asleep()).toBe(true);
  });

  it('another process serves the thread now', async () => {
    const t = await thread();
    t.otherCtx.db().prepare('UPDATE agents SET pid = 1 WHERE session_id = ?').run(ROOT);
    await t.ask();
    await pass(10_000);
    expect(t.commands).toEqual([]);
  });
});

describe('a command that fails', () => {
  const unspent = (ctx: HubContext) => ctx.db().prepare('SELECT count(*) AS n FROM messages WHERE notified_at IS NULL').get()?.n;

  it('twice, then works: one wake, and it waits in between', async () => {
    const t = await thread({ runs: [FAILED, FAILED, OK] });
    await t.ask();
    await pass(1_000);
    expect(t.commands).toHaveLength(1);
    await pass(1_000);
    expect(t.commands).toHaveLength(1); // not at once again
    expect(t.waits()).toBe(true);
    await t.live(60_000);
    expect(t.commands).toHaveLength(3);
    expect(t.asleep()).toBe(true);
    expect(unspent(t.ctx)).toBe(0);
  });

  it('every time: given up for this session, and the question is still there for the next turn', async () => {
    const t = await thread({ runs: Array.from({ length: 9 }, () => FAILED) });
    await t.ask();
    await t.live(300_000);
    expect(t.commands).toHaveLength(MAX_FAILURES);
    expect(t.asleep()).toBe(true);
    expect(unspent(t.ctx)).toBe(1);
    expect(t.ctx.logs.join('\n')).toMatch(/not trying again.*no such thread/);
    await t.prompt();
    await t.hook('stop', { stop_hook_active: true });
    await t.live(20_000);
    expect(t.commands).toHaveLength(MAX_FAILURES);
    expect(t.asleep()).toBe(true);
  });

  it('while a new turn runs: the question holds that turn’s end instead', async () => {
    let finish: (run: CodexRun) => void = () => undefined;
    const t = await thread({ runs: [new Promise<CodexRun>((r) => (finish = r))] });
    await t.ask('whose?');
    await pass(2_000);
    expect(t.commands).toHaveLength(1);
    await t.prompt();
    finish(FAILED);
    await flush();
    expect(unspent(t.ctx)).toBe(1);
    expect(await t.hook('stop')).toMatchObject({ decision: 'block', reason: expect.stringContaining('whose?') as string });
  });

  it('late: a turn that ended meanwhile waits for messages of its own', async () => {
    let finish: (run: CodexRun) => void = () => undefined;
    const t = await thread({ runs: [new Promise<CodexRun>((r) => (finish = r))] });
    await t.ask();
    await pass(2_000);
    await t.prompt();
    await t.hook('stop');
    await pass(2_000);
    expect(t.waits()).toBe(true);
    finish(FAILED);
    await flush();
    expect(t.waits()).toBe(true);
    await t.live(20_000);
    expect(t.commands).toHaveLength(1); // the prompt has shown that question
    await t.ask();
    await t.live(20_000);
    expect(t.commands).toHaveLength(2);
  });

  it('by running too long: it may have worked, so that question is spent, but a newer one still wakes', async () => {
    const t = await thread({ runs: [TIMEOUT] });
    await t.ask('one?');
    await t.live(60_000);
    expect(t.commands).toHaveLength(1);
    expect(unspent(t.ctx)).toBe(0);
    await t.ask('two?');
    await t.live(20_000);
    expect(t.commands).toHaveLength(2);
    expect(t.commands[1]?.at(-1)).toContain('1 question from');
  });
});

describe('a hub that fails', () => {
  it('just as the wait begins: it looks again later', async () => {
    const t = await thread({ idle: false });
    await t.hook('stop');
    const db = vi.spyOn(t.ctx, 'db').mockImplementation(() => {
      throw new Error('disk gone');
    });
    await pass(5_000);
    db.mockRestore();
    await t.ask();
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });

  it('to be read: the server goes on answering, and the wake comes later', async () => {
    const t = await thread();
    await t.ask();
    const db = vi.spyOn(t.ctx, 'db').mockImplementation(() => {
      throw new Error('disk gone');
    });
    await pass(30_000);
    expect(await t.client.listTools()).not.toHaveLength(0);
    expect(t.commands).toEqual([]);
    db.mockRestore();
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });

  it('to be locked: nothing is claimed until it is free, and the server waits a moment only', async () => {
    const t = await thread();
    await t.ask();
    const holder = hub.agent().db();
    holder.exec('BEGIN IMMEDIATE');
    const t0 = performance.now();
    await pass(1_000);
    expect(performance.now() - t0).toBeLessThan(2_000);
    holder.exec('ROLLBACK');
    expect(t.commands).toEqual([]);
    await t.live(20_000);
    expect(t.commands).toHaveLength(1);
  });
});
