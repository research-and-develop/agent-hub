/**
 * One hub process (`node mcp.js`) and the pipe to it: start, calls with a deadline,
 * cancel, end. It knows nothing about sessions; `children.ts` decides which process
 * serves whom. It runs inside the OpenCode server, so nothing here blocks or is thrown
 * outside a promise.
 *
 * - **Hooks get an answer or null.** A `wait` has no deadline; any other event has 5 s,
 *   counted from the moment the hook ran, also while the process was still starting.
 * - **Tools get an answer or a `BridgeError`,** whose words a model can read.
 * - **Three missed deadlines in a row** mean that the process hangs: `onHung`.
 */
import { spawn, type ChildProcess } from 'node:child_process';

import { ANSWERS, HOOK_DEADLINE_MS, LATE_MS, OPENCODE_HOOK, PLUGIN_CLIENT, type AnswerTo, type HookCall, type HookEvent } from '../adapters/opencode/wire';
import type { SessionId } from '../core/schemas';
import { z } from '../core/z';

export const BRIDGE_TIMING = {
  hookMs: HOOK_DEADLINE_MS,
  /** A hook call this old isn't sent any more: the process counts its age from when it arrives. */
  lateMs: LATE_MS,
  /** `hub_ask` waits up to 120 s. */
  toolMs: 150_000,
  /** From the start to the first answer. */
  startMs: 10_000,
  /** From the end of its input to its exit. */
  exitMs: 5_000,
  /** How long an answer may still come after the cancel. */
  crossedMs: 5_000,
};
export type BridgeTiming = typeof BRIDGE_TIMING;
const MISSES = 3;

/** Its message is for whoever called: a model, or the user. */
export class BridgeError extends Error {}
class Deadline extends BridgeError {}

const Reply = z.object({ id: z.int(), result: z.unknown(), error: z.object({ message: z.string() }).optional() });
const Welcome = z.object({ instructions: z.string() });
export const HubTool = z.object({ name: z.string(), description: z.string(), inputSchema: z.looseObject({}) });
export type HubTool = z.output<typeof HubTool>;
const ToolList = z.object({ tools: z.array(HubTool) });
const ToolAnswer = z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean().optional() });

export interface BridgeOptions {
  node: string;
  mcp: string;
  cwd: string;
  /** OpenCode's version. */
  version: string;
  env?: NodeJS.ProcessEnv;
  timing?: Partial<BridgeTiming>;
  /** It is gone, though nobody ended it. Told once. */
  onGone?(bridge: Bridge): void;
  /** It runs but doesn't answer. Told once; whoever hears it replaces it. */
  onHung?(bridge: Bridge): void;
}

export interface HookOptions<E extends HookEvent> {
  signal?: AbortSignal;
  /** When the hook ran, on `performance.now()`. Default: now. */
  since?: number;
  /** An answer that crossed the cancel in the pipe. */
  onLate?(answer: AnswerTo<E>): void;
}

interface Pending {
  settle(reply: { result: unknown } | BridgeError): void;
  /** Cancelled: nobody waits for it, but its answer may be on the way. */
  onLate?: (result: unknown) => void;
  cancelled?: boolean;
  isWait: boolean;
  cancel(reason: BridgeError): void;
}

const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Bridge {
  readonly pid: number | undefined;
  /** The handshake: the hub's instructions. Rejects with a `BridgeError` when the process can't be used. */
  readonly ready: Promise<string>;
  private readonly child: ChildProcess;
  private readonly options: BridgeOptions;
  private readonly timing: BridgeTiming;
  private readonly pending = new Map<number, Pending>();
  private lastId = 0;
  private misses = 0;
  private said = '';
  private state: 'running' | 'hung' | 'ending' | 'gone' = 'running';

  constructor(options: BridgeOptions) {
    this.options = options;
    this.timing = { ...BRIDGE_TIMING, ...options.timing };
    const { AGENT_HUB_NAME: _one, ...env } = options.env ?? process.env; // one name can't serve many sessions
    this.child = spawn(options.node, [options.mcp], { cwd: options.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.pid = this.child.pid;
    this.child.once('error', (e) => this.gone(textOf(e)));
    this.child.once('exit', (code, signal) => {
      const gone = () => this.gone(`it ended with ${signal ?? `code ${code}`}`);
      this.child.once('close', gone); // once its last words are read
      setTimeout(gone, 200).unref(); // something it started may keep the pipes open
    });
    for (const pipe of [this.child.stdin, this.child.stdout, this.child.stderr]) pipe?.on('error', () => undefined); // its exit says it all
    this.child.stderr?.setEncoding('utf8').on('data', (text: string) => (this.said = (this.said + text).slice(-2_000)));
    this.read();
    this.ready = this.handshake();
    this.ready.catch(() => undefined); // also when nobody asks
  }

  /** It takes calls. */
  get usable(): boolean {
    return this.state === 'running';
  }
  get hung(): boolean {
    return this.state === 'hung';
  }

  async tools(): Promise<HubTool[]> {
    return ToolList.parse(await this.request('tools/list', {}, { ms: this.timing.startMs })).tools.filter((t) => t.name !== OPENCODE_HOOK);
  }

  /** A hub tool, for the model. `isError`: the hub refused, and `text` says why. */
  async tool(session: SessionId, name: string, args: unknown, signal?: AbortSignal): Promise<{ text: string; isError: boolean }> {
    const { content, isError } = ToolAnswer.parse(await this.call(session, name, args, { ms: this.timing.toolMs, signal }));
    return { text: content.map((c) => c.text).join('\n'), isError: isError === true };
  }

  /** One hook event. Null: nothing to say, or no answer in time. Never rejects. */
  async hook<E extends HookEvent>(session: SessionId, call: Extract<HookCall, { event: E }>, { signal, since = performance.now(), onLate }: HookOptions<E> = {}): Promise<AnswerTo<E> | null> {
    const age = performance.now() - since;
    if (call.event !== 'wait' && age >= this.timing.lateMs) return null;
    const read = (result: unknown): AnswerTo<E> | null => readAnswer(call.event as E, result);
    const late = onLate && ((result: unknown) => {
      const answer = read(result);
      if (answer !== null) onLate(answer);
    });
    try {
      const result = await this.call(session, OPENCODE_HOOK, call, { ms: call.event === 'wait' ? null : this.timing.hookMs - age, signal, onLate: late, isWait: call.event === 'wait' });
      return read(result);
    } catch (e) {
      if (e instanceof Deadline) this.missed();
      return null;
    }
  }

  /** No new calls. Waits are cancelled, running calls finish, then it ends and its session with it, unless another process took that over. */
  end(): void {
    if (this.state === 'ending' || this.state === 'gone') return;
    this.state = 'ending';
    for (const p of [...this.pending.values()]) if (p.isWait) p.cancel(new BridgeError('The hub process is ending.'));
    this.endWhenIdle();
  }

  /** At once. */
  kill(): void {
    if (this.state === 'gone') return;
    this.state = 'ending';
    this.child.kill();
  }

  private async handshake(): Promise<string> {
    const params = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: PLUGIN_CLIENT, version: this.options.version } };
    try {
      const { instructions } = Welcome.parse(await this.request('initialize', params, { ms: this.timing.startMs }));
      this.write({ method: 'notifications/initialized' });
      return instructions;
    } catch (e) {
      // Said at once, not at its exit: until then whoever asks again would get this same failure, for ever.
      if (this.state === 'running') {
        this.kill();
        this.options.onGone?.(this);
      }
      throw e instanceof BridgeError ? e : new BridgeError(`agent-hub's process answered with something unexpected: ${textOf(e)}`);
    }
  }

  private call(session: SessionId, name: string, args: unknown, options: RequestOptions): Promise<unknown> {
    return this.request('tools/call', { name, arguments: args, _meta: { threadId: session, sessionId: session } }, options);
  }

  private request(method: string, params: object, { ms, signal, onLate, isWait = false }: RequestOptions): Promise<unknown> {
    if (this.state !== 'running') return Promise.reject(new BridgeError('The agent-hub process for this session has ended. Call again.'));
    if (signal?.aborted) return Promise.reject(new BridgeError('Cancelled.'));
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const entry: Pending = {
        isWait,
        ...(onLate ? { onLate } : {}),
        settle: (reply) => {
          this.pending.delete(id);
          if (!entry.cancelled) {
            done();
            if (reply instanceof BridgeError) reject(reply);
            else resolve(reply.result);
          } else if (!(reply instanceof BridgeError)) entry.onLate?.(reply.result);
          this.endWhenIdle();
        },
        cancel: (reason) => {
          if (entry.cancelled) return;
          done();
          this.write({ method: 'notifications/cancelled', params: { requestId: id } });
          // The process doesn't answer a cancelled call, so a call is only kept when an answer that crossed the cancel matters.
          if (entry.onLate) {
            entry.cancelled = true;
            setTimeout(() => this.pending.delete(id), this.timing.crossedMs).unref();
          } else this.pending.delete(id);
          reject(reason);
          this.endWhenIdle();
        },
      };
      const onAbort = () => entry.cancel(new BridgeError('Cancelled.'));
      const timer = ms === null ? undefined : setTimeout(() => entry.cancel(new Deadline(`agent-hub did not answer within ${Math.round(ms / 1000)} s.`)), Math.max(ms, 0));
      timer?.unref();
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, entry);
      this.write({ id, method, params });
    });
  }

  private write(message: object): void {
    if (this.child.stdin?.writable) this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private read(): void {
    let rest = '';
    this.child.stdout?.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) this.take(line);
    });
  }

  private take(line: string): void {
    let reply: z.output<typeof Reply>;
    try {
      reply = Reply.parse(JSON.parse(line));
    } catch {
      return; // not an answer to us
    }
    this.misses = 0;
    this.pending.get(reply.id)?.settle(reply.error ? new BridgeError(`agent-hub: ${reply.error.message}`) : { result: reply.result });
  }

  private missed(): void {
    if (++this.misses < MISSES || this.state !== 'running') return;
    this.state = 'hung';
    this.options.onHung?.(this);
  }

  private endWhenIdle(): void {
    if (this.state !== 'ending' || [...this.pending.values()].some((p) => !p.cancelled) || this.child.stdin?.writableEnded) return;
    this.child.stdin?.end();
    setTimeout(() => this.state !== 'gone' && this.child.kill(), this.timing.exitMs).unref();
  }

  private gone(why: string): void {
    if (this.state === 'gone') return;
    const expected = this.state === 'ending';
    this.state = 'gone';
    const last = this.said.trim().split('\n').at(-1);
    const error = new BridgeError(`agent-hub's process stopped: ${last || why}`);
    for (const p of [...this.pending.values()]) p.settle(error);
    if (!expected) this.options.onGone?.(this);
  }
}

interface RequestOptions {
  /** null: no deadline. */
  ms: number | null;
  signal?: AbortSignal | undefined;
  onLate?: ((result: unknown) => void) | undefined;
  isWait?: boolean;
}

/** One side may be older than the other while a hub is updated: what can't be read counts as no answer. */
function readAnswer<E extends HookEvent>(event: E, result: unknown): AnswerTo<E> | null {
  const text = ToolAnswer.safeParse(result).data?.content[0]?.text;
  if (text === undefined || !(event in ANSWERS)) return null;
  try {
    return ANSWERS[event as keyof typeof ANSWERS].parse(JSON.parse(text)) as AnswerTo<E>;
  } catch {
    return null;
  }
}
