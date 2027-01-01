/**
 * Every session the plugin serves, one record per root session, shared by all folders.
 *
 * OpenCode evaluates the plugin once per folder and again after every change of its
 * files, so what must survive that lives on `globalThis`: the records with their hub
 * processes, and which instance runs in which folder. Each evaluation has its own
 * `Registry` over the same `Shared`. Objects made by an older evaluation stay in there,
 * so their shape is a contract between builds: **change it, and raise the number in
 * `KEY`.** The sessions then move over to new processes, as after any update.
 *
 * One instance acts for a session: the one in the session's folder. `reconcile` runs
 * after every change and makes things as `target` says (`state.ts`).
 */
import type { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { hubSessionId } from '../adapters/opencode/sessionId';
import type { AnswerTo, Note, Receipt } from '../adapters/opencode/wire';
import type { AbsolutePath, SessionId } from '../core/schemas';
import type { Bridge } from './bridge';
import type { Catalogue } from './catalogue';
import { Child, type ChildSpec, type ChildTiming } from './children';
import type { SessionFacts } from './opencode';
import { change, newState, target, type Change, type SessionState, type WaitArgs } from './state';

const KEY = Symbol.for('agent-hub.opencode/1');
/** How long a session that is neither open nor working stays on the hub, and how long a folder may be without the plugin. */
export const GRACE_MS = 60_000;

/** The plugin in one folder. */
export interface Instance extends ChildSpec {
  /** Waking is on (`hub install opencode --no-doorbell` turns it off). */
  wake: boolean;
  /** What OpenCode says about a session; null when it says nothing, as for one that is gone. Never rejects. */
  facts(id: OpenCodeSessionId): Promise<SessionFacts | null>;
  /** Starts a turn with a wake's note. False when that failed. */
  deliver(root: OpenCodeSessionId, note: Note): Promise<boolean>;
}

export interface SessionRecord {
  readonly root: OpenCodeSessionId;
  /** Its id on the hub. */
  readonly id: SessionId;
  readonly child: Child;
  state: SessionState;
  wait: { key: string; bridge: Bridge; cancel: AbortController } | null;
  grace: ReturnType<typeof setTimeout> | null;
  restart: ReturnType<typeof setTimeout> | null;
}

export interface Shared {
  instances: Map<string, Instance>;
  records: Map<string, SessionRecord>;
  /** A session's parent, null for a root: a subagent's, and a side thread's main session. */
  parents: Map<string, OpenCodeSessionId | null>;
  /** What the hub offers, asked once per build. */
  catalogue: { build: string; asked: Promise<Catalogue> } | null;
  /** Why the hub can't be used, in words for the user; null when it can. */
  problem: string | null;
}
export const newShared = (): Shared => ({ instances: new Map(), records: new Map(), parents: new Map(), catalogue: null, problem: null });
export const processShared = (): Shared => ((globalThis as { [KEY]?: Shared })[KEY] ??= newShared());

const folderKey = (folder: string) => (process.platform === 'win32' ? folder.toLowerCase() : folder);
/** So many parents at most; it never loops. */
const MAX_DEPTH = 20;

export class Registry {
  readonly shared: Shared;
  private readonly graceMs: number;
  private readonly waitRetryMs: number;
  private readonly timing: Partial<ChildTiming>;

  constructor(shared: Shared = processShared(), { graceMs = GRACE_MS, waitRetryMs = 10_000, ...timing }: Partial<ChildTiming> & { graceMs?: number; waitRetryMs?: number } = {}) {
    this.shared = shared;
    this.graceMs = graceMs;
    this.waitRetryMs = waitRetryMs;
    this.timing = timing;
  }

  /** The plugin was loaded in a folder: it takes the folder's sessions over, and those whose folder nobody serves if they moved here. */
  async load(instance: Instance): Promise<void> {
    this.shared.instances.set(folderKey(instance.folder), instance);
    const mine = [...this.shared.records.values()].filter((r) => this.instanceOf(r) === instance || !this.instanceOf(r));
    for (const record of mine) this.reconcile(record);
    await Promise.all(mine.map((record) => this.refresh(record, instance)));
  }

  /** It was unloaded. Its sessions keep their process for a while; a newer instance in the folder has taken them over already. */
  unload(instance: Instance): void {
    const key = folderKey(instance.folder);
    if (this.shared.instances.get(key) !== instance) return;
    this.shared.instances.delete(key);
    for (const record of this.shared.records.values()) if (folderKey(record.state.folder) === key) this.reconcile(record);
  }

  /** The root session of `id`, asking OpenCode for what isn't known yet. Null when the session is gone. */
  async rootOf(id: OpenCodeSessionId, instance: Instance): Promise<OpenCodeSessionId | null> {
    let at = id;
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      let parent = this.shared.parents.get(at);
      if (parent === undefined) {
        const facts = await instance.facts(at);
        if (!facts) return null;
        parent = this.shared.parents.get(at) ?? facts.parentID ?? null; // an event may have said more meanwhile
        this.shared.parents.set(at, parent);
      }
      if (parent === null) return at;
      at = parent;
    }
    return null;
  }

  /**
   * The session's record, made if there is none. No `await`: two that ask at once get the same.
   * `folder` is the root session's own, where its hooks run; a subagent may work in another.
   */
  open(root: OpenCodeSessionId, folder: AbsolutePath): SessionRecord {
    const known = this.shared.records.get(root);
    if (known) return known;
    const record: SessionRecord = {
      root,
      id: hubSessionId(root),
      state: newState(folder),
      child: new Child(hubSessionId(root), { opened: (answer) => this.apply(record, { type: 'opened', ...answer }), changed: () => this.reconcile(record) }, this.timing),
      wait: null,
      grace: null,
      restart: null,
    };
    this.shared.records.set(root, record);
    this.reconcile(record);
    return record;
  }

  /** The session's hub process, for a call of its own. Rejects with a `BridgeError`. */
  bridge(record: SessionRecord, caller: Instance): Promise<Bridge> {
    this.stopGrace(record);
    // The folder's own instance knows the present build; a caller that was just unloaded may not.
    const got = record.child.get(this.specOf(record, this.instanceOf(record) ?? caller));
    this.reconcile(record);
    return got;
  }

  apply(record: SessionRecord, c: Change): void {
    record.state = change(record.state, record.root, c);
    this.reconcile(record);
  }

  /** The session is closed for good: its process ends now, and its claims are released. */
  drop(record: SessionRecord): void {
    if (this.shared.records.get(record.root) === record) this.shared.records.delete(record.root);
    this.stopGrace(record);
    this.stopWait(record);
    if (record.restart) clearTimeout(record.restart);
    record.child.end();
  }

  /** Its parent, once an event said it. A session that had a record of its own until then loses it. */
  learn(id: OpenCodeSessionId, parent: OpenCodeSessionId | null): void {
    this.shared.parents.set(id, parent);
    const own = parent === null ? undefined : this.shared.records.get(id);
    if (own) this.drop(own);
  }

  /** What OpenCode says now, for what changed while nobody listened. */
  async refresh(record: SessionRecord, instance: Instance): Promise<void> {
    for (let tried = 0; tried < 3; tried++) {
      const before = record.state;
      const ids = [...new Set([record.root, ...before.busy])];
      const facts = await Promise.all(ids.map((id) => instance.facts(id)));
      if (this.shared.records.get(record.root) !== record) return;
      if (record.state !== before) continue; // an event came meanwhile, and the facts may be older
      const own = facts[0];
      if (own && folderKey(own.folder) !== folderKey(before.folder)) this.apply(record, { type: 'moved', folder: own.folder });
      if (own) this.apply(record, { type: 'reverted', staged: own.reverted });
      ids.forEach((session, i) => {
        if (facts[i]?.executing) this.apply(record, { type: 'executing', session });
        else if (before.busy.includes(session)) this.apply(record, { type: 'ended', session, how: facts[i]?.failed ? 'other' : 'normal' });
      });
      return;
    }
  }

  /** Is `instance` the one that acts for the session? Events reach all of them. Without one in the session's folder any may. */
  actsFor(record: SessionRecord, instance: Instance): boolean {
    return (this.instanceOf(record) ?? instance) === instance;
  }

  private instanceOf(record: SessionRecord): Instance | undefined {
    return this.shared.instances.get(folderKey(record.state.folder));
  }

  private specOf({ state: { folder } }: SessionRecord, { build, node, mcp, version }: ChildSpec): ChildSpec {
    return { build, folder, node, mcp, version };
  }

  private reconcile(record: SessionRecord): void {
    if (this.shared.records.get(record.root) !== record) return;
    const instance = this.instanceOf(record);
    const want = target(record.state, record.root, { loaded: instance !== undefined, wake: instance?.wake ?? false });
    if (want.child) this.stopGrace(record);
    else this.startGrace(record);
    if (instance && want.child && !record.child.fits(this.specOf(record, instance))) this.start(record);
    this.keepWaiting(record, record.child.moving ? null : want.wait);
  }

  private start(record: SessionRecord): void {
    if (record.restart) return;
    const instance = this.instanceOf(record);
    const pause = instance && record.child.restartPause(this.specOf(record, instance));
    if (pause === undefined || pause === null) return;
    const go = () => {
      record.restart = null;
      const now = this.instanceOf(record);
      if (now && this.shared.records.get(record.root) === record) record.child.get(this.specOf(record, now)).catch(() => undefined); // told when somebody needs it
    };
    if (pause === 0) return go();
    record.restart = setTimeout(go, pause);
    record.restart.unref();
  }

  private startGrace(record: SessionRecord): void {
    if (record.grace) return;
    record.grace = setTimeout(() => this.drop(record), this.graceMs);
    record.grace.unref();
  }

  private stopGrace(record: SessionRecord): void {
    if (record.grace) clearTimeout(record.grace);
    record.grace = null;
  }

  private stopWait(record: SessionRecord): void {
    record.wait?.cancel.abort();
    record.wait = null;
  }

  private keepWaiting(record: SessionRecord, args: WaitArgs | null): void {
    const bridge = record.child.bridge;
    const key = args && JSON.stringify(args);
    if (record.wait && (record.wait.key !== key || record.wait.bridge !== bridge)) this.stopWait(record);
    if (!args || !key || !bridge || record.wait) return;
    const wait = { key, bridge, cancel: new AbortController() };
    record.wait = wait;
    const back = (answer: AnswerTo<'wait'>) => answer.kind === 'wake' && this.giveBack(record, wait.bridge, answer.receipt);
    void bridge.hook(record.id, { event: 'wait', ...args }, { signal: wait.cancel.signal, onLate: back }).then(async (answer) => {
      if (record.wait !== wait) return void (answer && back(answer));
      if (!answer) {
        // Its process is gone, and the next one waits; or the hub's file could not be used, and it is asked again later.
        setTimeout(() => {
          if (record.wait !== wait) return;
          record.wait = null;
          this.reconcile(record);
        }, this.waitRetryMs).unref();
        return;
      }
      if (answer.kind === 'elsewhere') {
        record.wait = null;
        return this.apply(record, { type: 'elsewhere' });
      }
      const started = await (this.instanceOf(record)?.deliver(record.root, answer.note) ?? false);
      if (!started) back(answer);
      if (record.wait === wait) record.wait = null;
      this.reconcile(record);
    });
  }

  /** The wake started no turn: its messages may wake again. */
  private giveBack(record: SessionRecord, from: Bridge, receipt: Receipt): void {
    const bridge = record.child.bridge ?? from;
    void bridge.hook(record.id, { event: 'unwake', receipt });
  }
}
