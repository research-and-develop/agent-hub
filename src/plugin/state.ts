/**
 * What the plugin knows about one root session, and what follows from it. Pure: an
 * event or a hook call is a `Change`; after every one of them `target` says what should
 * be there now, and the registry makes it so (`registry.ts`). So nothing depends on an
 * event that came while the plugin was being reloaded, or on the order of two of them.
 */
import type { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import type { CallOf, HookStart } from '../adapters/opencode/wire';
import type { AbsolutePath, MessageSeq, PromptId } from '../core/schemas';

export interface SessionState {
  /** Where the session works now. */
  readonly folder: AbsolutePath;
  /** The windows that have it open. */
  readonly windows: readonly string[];
  /** The sessions of its tree that are executing: itself and its subagents. */
  readonly busy: readonly OpenCodeSessionId[];
  /** Its present or last turn; null when it had none since the plugin knows it. */
  readonly turn: PromptId | null;
  /** That turn went on because a hold kept it going. */
  readonly held: boolean;
  /** How its last execution ended: `other` is a failure or an interrupt. */
  readonly lastEnd: 'normal' | 'other' | null;
  /** Its first child said whether the hub knows the session. */
  readonly opened: boolean;
  /** What the next orientation is for; null when none is due. */
  readonly start: HookStart | null;
  /** Until its first turn it is woken only for messages after this one. */
  readonly floor: MessageSeq | null;
  /** A revert is staged: a wake would start nothing. */
  readonly reverted: boolean;
  /** Another live process holds the session on the hub. */
  readonly elsewhere: boolean;
}

export type Change =
  | { type: 'watched'; window: string }
  | { type: 'unwatched'; window: string }
  | { type: 'executing'; session: OpenCodeSessionId }
  | { type: 'ended'; session: OpenCodeSessionId; how: 'normal' | 'other' }
  /** A model call of the root session is next. `turn` is the id to use if one starts. */
  | { type: 'step'; first: boolean; turn: PromptId }
  | { type: 'held' }
  | { type: 'opened'; start: HookStart; floor: MessageSeq }
  /** An orientation for `start` was given. */
  | { type: 'oriented'; start: HookStart }
  | { type: 'compacted' }
  | { type: 'moved'; folder: AbsolutePath }
  | { type: 'reverted'; staged: boolean }
  | { type: 'elsewhere' };

export const newState = (folder: AbsolutePath, reverted = false): SessionState => ({
  folder, windows: [], busy: [], turn: null, held: false, lastEnd: null, opened: false, start: null, floor: null, reverted, elsewhere: false,
});

const withItem = <T>(items: readonly T[], item: T) => (items.includes(item) ? items : [...items, item]);
const without = <T>(items: readonly T[], item: T) => (items.includes(item) ? items.filter((i) => i !== item) : items);

/** The state after `c`; the same object when nothing changed. */
export function change(s: SessionState, root: OpenCodeSessionId, c: Change): SessionState {
  const next = { ...s, ...changed(s, root, c) };
  return (Object.keys(next) as (keyof SessionState)[]).every((k) => next[k] === s[k]) ? s : next;
}

function changed(s: SessionState, root: OpenCodeSessionId, c: Change): Partial<SessionState> {
  switch (c.type) {
    case 'watched':
      // Opened anew: worth asking again who holds it.
      return { windows: withItem(s.windows, c.window), elsewhere: s.elsewhere && s.windows.length > 0 };
    case 'unwatched':
      return { windows: without(s.windows, c.window) };
    case 'executing':
      return { busy: withItem(s.busy, c.session), elsewhere: s.elsewhere && c.session !== root };
    case 'ended':
      return { busy: without(s.busy, c.session), ...(c.session === root ? { lastEnd: c.how } : {}) };
    case 'step':
      // Without a turn it is one that OpenCode resumed in the middle, after a restart.
      return { busy: withItem(s.busy, root), elsewhere: false, ...(c.first || s.turn === null ? { turn: c.turn, held: false, floor: null } : {}) };
    case 'held':
      return { held: true };
    case 'opened':
      // Only the first child knows; a later one finds what the first made.
      return s.opened ? {} : { opened: true, start: s.start ?? c.start, floor: s.turn === null ? c.floor : null };
    case 'oriented':
      return s.start === c.start ? { start: null } : {};
    case 'compacted':
      return { start: 'compact' };
    case 'moved':
      return { folder: c.folder };
    case 'reverted':
      return { reverted: c.staged };
    case 'elsewhere':
      return { elsewhere: true };
  }
}

export type WaitArgs = Omit<CallOf<'wait'>, 'event'>;

export interface Target {
  /** Its hub process runs. When not, it goes after a while (`GRACE_MS`). */
  child: boolean;
  /** The `wait` that is pending; null for none. */
  wait: WaitArgs | null;
}

/** What should be there. `loaded`: the plugin runs in the session's folder; `wake`: waking is on. */
export function target(s: SessionState, root: OpenCodeSessionId, { loaded, wake }: { loaded: boolean; wake: boolean }): Target {
  const open = s.windows.length > 0;
  const waits = loaded && wake && open && s.opened && !s.busy.includes(root) && s.lastEnd !== 'other' && !s.reverted && !s.elsewhere;
  return {
    child: loaded && (open || s.busy.length > 0),
    wait: waits ? { held: s.turn === null || s.held, ...(s.turn === null ? {} : { turn: s.turn }), ...(s.floor === null ? {} : { floor: s.floor }) } : null,
  };
}
