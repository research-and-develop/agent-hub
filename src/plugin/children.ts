/**
 * The hub process of one root session: which one serves it now, and how it is replaced.
 *
 * - **A replacement goes in one order:** start the new process, let it take the session
 *   over (`open`), and only then end the old one, after its running calls. So the claims
 *   stay, and nobody sees the session leave. While that runs, new calls wait for the new
 *   process: one that reached the old one later would take the session back.
 * - **One that stopped or hangs** is started again at the next need, and by itself after a
 *   short pause while the session is open, at most `RESTARTS` times in `RESTARTS_MS`.
 */
import type { AnswerTo } from '../adapters/opencode/wire';
import type { AbsolutePath, SessionId } from '../core/schemas';
import { Bridge, BridgeError, type BridgeTiming } from './bridge';

export const RESTARTS = 3;
export const RESTARTS_MS = 5 * 60_000;
/** `open` without an answer: the hub's file was busy. */
const OPEN_TRIES = 3;
/** And then, by itself, no sooner than this. */
const BUSY_PAUSE_MS = 10_000;
/** After any failed start. Never 0: a failure that comes at once would else be repeated without a break, and OpenCode would stand still. */
const FAILED_PAUSE_MS = 100;

/** The process runs, but the hub's file can't be used. It may be asked itself, and says why. */
export class NotOpened extends BridgeError {
  readonly bridge: Bridge;
  constructor(bridge: Bridge) {
    super('agent-hub is busy and did not answer. Try again in a moment.');
    this.bridge = bridge;
  }
}

export const CHILD_TIMING = { openPauseMs: 300 };
export type ChildTiming = typeof CHILD_TIMING & Partial<BridgeTiming>;

/** What a process is started with. Two with the same `build` and `folder` are as good as each other. */
export interface ChildSpec {
  build: string;
  folder: AbsolutePath;
  node: string;
  mcp: string;
  version: string;
}
const same = (a: ChildSpec, b: ChildSpec) => a.build === b.build && a.folder === b.folder;

interface Running {
  spec: ChildSpec;
  bridge: Bridge;
}

export interface ChildEvents {
  /** The new process has the session. */
  opened(answer: AnswerTo<'open'>): void;
  /** A process took over, or stopped. */
  changed(): void;
}

export class Child {
  private current: Running | null = null;
  /** Started, but it doesn't have the session yet. */
  private next: Running | null = null;
  private starting: { spec: ChildSpec; done: Promise<Bridge> } | null = null;
  /** When processes of `failedSpec` stopped or hung. */
  private failures: number[] = [];
  private failedSpec: ChildSpec | null = null;
  /** No start by itself before this. */
  private notBefore = 0;
  private ended = false;
  private readonly session: SessionId;
  private readonly events: ChildEvents;
  private readonly timing: ChildTiming;

  constructor(session: SessionId, events: ChildEvents, timing: Partial<ChildTiming> = {}) {
    this.session = session;
    this.events = events;
    this.timing = { ...CHILD_TIMING, ...timing };
  }

  /** The process that has the session, if it takes calls. */
  get bridge(): Bridge | null {
    return this.current?.bridge.usable ? this.current.bridge : null;
  }

  /** A process is on its way to take the session over. */
  get moving(): boolean {
    return this.starting !== null;
  }

  /** The process that has the session is the right one, or that is on its way. */
  fits(spec: ChildSpec): boolean {
    return this.starting ? same(this.starting.spec, spec) : this.bridge !== null && this.current !== null && same(this.current.spec, spec);
  }

  /** How long to wait before starting one again by itself; null: no more for now. */
  restartPause(spec: ChildSpec): number | null {
    const failed = this.recentFailures(spec);
    return failed > RESTARTS ? null : Math.max((failed - 1) * 2_000, this.notBefore - Date.now(), 0);
  }

  /** The right process, started if need be. Two that ask at once get the same. Rejects with a `BridgeError`. */
  async get(spec: ChildSpec): Promise<Bridge> {
    while (this.starting && !same(this.starting.spec, spec)) await this.starting.done.catch(() => undefined);
    if (this.ended) throw new BridgeError('This session was closed.');
    if (this.starting) return this.starting.done;
    if (this.current?.bridge.usable && same(this.current.spec, spec)) return this.current.bridge;
    const starting = { spec, done: this.replace(spec) };
    this.starting = starting;
    const over = () => {
      this.starting = null;
      this.events.changed();
    };
    starting.done.then(over, over);
    return starting.done;
  }

  /** For good: the session is closed. */
  end(): void {
    this.ended = true;
    this.current?.bridge.end();
    this.next?.bridge.end();
    this.current = this.next = null;
  }

  private async replace(spec: ChildSpec): Promise<Bridge> {
    const old = this.current;
    try {
      const fresh = this.started(spec);
      await fresh.bridge.ready;
      const answer = await this.open(fresh.bridge);
      if (this.ended) {
        fresh.bridge.end();
        throw new BridgeError('This session was closed.');
      }
      if (!answer) throw new NotOpened(fresh.bridge);
      this.current = fresh;
      this.next = null;
      this.events.opened(answer);
      retire(old);
      return fresh.bridge;
    } catch (e) {
      this.notBefore = Date.now() + (e instanceof NotOpened ? BUSY_PAUSE_MS : FAILED_PAUSE_MS);
      // A new build that doesn't start is no reason to lose the one that runs. In another folder it would claim files of the wrong repo.
      if (old?.bridge.usable && old.spec.folder === spec.folder) return old.bridge;
      if (old?.bridge.hung) retire(old);
      throw e;
    }
  }

  private started(spec: ChildSpec): Running {
    if (this.next && (!this.next.bridge.usable || !same(this.next.spec, spec))) {
      retire(this.next);
      this.next = null;
    }
    if (this.next) return this.next;
    if (this.recentFailures(spec) > RESTARTS) throw new BridgeError(`agent-hub's process for this session stopped ${this.failures.length} times within a few minutes. It is tried again later.`);
    const lost = (bridge: Bridge) => {
      this.failed(spec);
      if (bridge.hung) return this.events.changed(); // replaced first, then ended
      if (this.current?.bridge === bridge) this.current = null;
      if (this.next?.bridge === bridge) this.next = null;
      if (!this.starting) this.events.changed();
    };
    const { node, mcp, folder: cwd, version } = spec;
    try {
      this.next = { spec, bridge: new Bridge({ node, mcp, cwd, version, timing: this.timing, onGone: lost, onHung: lost }) };
      return this.next;
    } catch (e) {
      this.failed(spec);
      throw new BridgeError(`agent-hub's process can't be started: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async open(bridge: Bridge): Promise<AnswerTo<'open'> | null> {
    for (let tried = 1; ; tried++) {
      const answer = await bridge.hook(this.session, { event: 'open' });
      if (answer || tried === OPEN_TRIES || !bridge.usable || this.ended) return answer;
      await new Promise((r) => setTimeout(r, this.timing.openPauseMs));
    }
  }

  /** Another build, or another folder, starts from zero. */
  private recentFailures(spec: ChildSpec): number {
    if (!this.failedSpec || !same(this.failedSpec, spec)) return 0;
    this.failures = this.failures.filter((at) => Date.now() - at < RESTARTS_MS);
    return this.failures.length;
  }

  private failed(spec: ChildSpec): void {
    this.failures = [...(this.recentFailures(spec) > 0 ? this.failures : []), Date.now()];
    this.failedSpec = spec;
  }
}

function retire(old: Running | null): void {
  if (old?.bridge.hung) old.bridge.kill();
  else old?.bridge.end();
}
