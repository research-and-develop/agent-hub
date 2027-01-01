/** What every part of one plugin instance works with. */
import { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { LATE_MS, type AnswerTo, type CallOf, type HookEvent } from '../adapters/opencode/wire';
import type { Logger } from '../core/log';
import type { Catalogue } from './catalogue';
import type { PluginContext } from './opencode';
import type { Instance, Registry, SessionRecord } from './registry';

export interface Hub {
  ctx: PluginContext;
  instance: Instance;
  registry: Registry;
  log: Logger;
  /** What the model is offered here; null until the hub said it. */
  offered: Catalogue | null;
}

export interface Working {
  record: SessionRecord;
  /** The session that calls: the root, or a subagent of it. */
  session: OpenCodeSessionId;
  isRoot: boolean;
}

/**
 * The record of the session a hook or a tool call names, which is at work then: also when
 * the event that says so was missed or is still on its way. Null when it can't be told whose it is.
 */
export async function working({ registry, instance }: Hub, sessionID: string): Promise<Working | null> {
  const session = OpenCodeSessionId.safeParse(sessionID).data;
  const root = session && (await registry.rootOf(session, instance));
  if (!session || !root) return null;
  const isRoot = session === root;
  const folder = isRoot || registry.shared.records.has(root) ? instance.folder : (await instance.facts(root))?.folder;
  if (!folder) return null;
  const record = registry.open(root, folder);
  // Its own hooks run where it works now, whatever event was missed.
  if (isRoot) registry.apply(record, { type: 'moved', folder });
  registry.apply(record, { type: 'executing', session });
  return { record, session, isRoot };
}

/**
 * A hook's question to the session's hub process. It holds OpenCode's turn up for no longer
 * than the deadline, also when the process has to be started first. Null: nothing to say, or not in time.
 */
export async function askHub<E extends Exclude<HookEvent, 'wait'>>({ registry, instance }: Hub, record: SessionRecord, call: CallOf<E>, lateMs = LATE_MS): Promise<AnswerTo<E> | null> {
  const since = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), lateMs)));
  const bridge = await Promise.race([registry.bridge(record, instance).catch(() => null), late]);
  clearTimeout(timer);
  return bridge && bridge.hook(record.id, call, { since });
}

/**
 * A hook that can't hurt OpenCode: an error in one would end the user's turn. Only the edit
 * gate's refusal may leave one, and it doesn't go through here.
 */
export const guarded =
  <E>(log: Logger, name: string, hook: (event: E) => Promise<void> | void) =>
  async (event: E): Promise<void> => {
    try {
      await hook(event);
    } catch (e) {
      log.warn('a hook failed; OpenCode goes on', { hook: name, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  };
