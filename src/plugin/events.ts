/**
 * OpenCode's session events. Every instance gets those of every folder; the one in the
 * session's folder acts on them (`registry.ts`). An event never makes a record: a
 * session comes to the hub when it is opened or works, which a window or a hook says.
 */
import type { Hub } from './hub';
import { SessionEvent } from './opencode';
import type { Change } from './state';

/** All that is asked for: OpenCode has an event for every piece of text a model writes. */
const TYPES = [
  ...['created', 'forked', 'moved', 'deleted', 'archived', 'compaction.ended'],
  ...['started', 'succeeded', 'failed', 'interrupted'].map((t) => `execution.${t}`),
  ...['staged', 'cleared', 'committed'].map((t) => `revert.${t}`),
].map((t) => `session.${t}`);
/** After the stream broke, which it shouldn't. */
const RETRY_MS = 1_000;

function changeFor({ type, data: { sessionID: session, location } }: SessionEvent, isRoot: boolean): Change | null {
  switch (type) {
    case 'session.execution.started':
      return { type: 'executing', session };
    case 'session.execution.succeeded':
      return { type: 'ended', session, how: 'normal' };
    case 'session.execution.failed':
    case 'session.execution.interrupted':
    case 'session.deleted':
    case 'session.archived':
      return { type: 'ended', session, how: 'other' };
  }
  if (!isRoot) return null;
  switch (type) {
    case 'session.moved':
      return location ? { type: 'moved', folder: location.directory } : null;
    case 'session.compaction.ended':
      return { type: 'compacted' };
    case 'session.revert.staged':
      return { type: 'reverted', staged: true };
    case 'session.revert.cleared':
    case 'session.revert.committed':
      return { type: 'reverted', staged: false };
    default:
      return null;
  }
}

export async function onEvent({ registry, instance }: Hub, raw: unknown): Promise<void> {
  const event = SessionEvent.safeParse(raw).data;
  if (!event) return;
  const { type, data, metadata } = event;
  const id = data.sessionID;
  if (type === 'session.created') return registry.learn(id, data.parentID ?? null);
  // A plain fork is an agent of its own; a side thread belongs to its main session, as a subagent does.
  if (type === 'session.forked') return registry.learn(id, metadata?.sideThread ? (data.parentID ?? null) : null);

  const root = await registry.rootOf(id, instance);
  const record = root && registry.shared.records.get(root);
  if (!record || !registry.actsFor(record, instance)) return;
  if (id === root && (type === 'session.deleted' || type === 'session.archived')) return registry.drop(record);
  const c = changeFor(event, id === root);
  if (c) registry.apply(record, c);
}

/** Until `signal` aborts. Never rejects. */
export async function listen(hub: Hub, signal: AbortSignal): Promise<void> {
  const { ctx, registry, instance, log } = hub;
  while (!signal.aborted) {
    try {
      for await (const event of ctx.event.subscribe({ types: TYPES, signal })) await onEvent(hub, event);
    } catch (e) {
      log.warn('reading events failed', { error: e instanceof Error ? e.message : String(e) });
    }
    if (signal.aborted) return;
    await new Promise((r) => setTimeout(r, RETRY_MS).unref());
    if (!signal.aborted) void registry.load(instance); // for what it missed
  }
}
