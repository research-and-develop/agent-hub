/** Whose call a Codex tool call is, from its `_meta`. */
import type { SessionId } from '../../core/schemas';
import type { CallerThread } from '../../core/session';

/**
 * A model's call: its own thread, and the root thread of its session (they
 * differ in a subagent). null unless both are there: a call that names only its
 * thread could be a subagent's, and must not become an agent of its own.
 */
export function modelCaller(meta: { threadId?: SessionId | undefined; sessionId?: SessionId | undefined }): CallerThread | null {
  return meta.threadId && meta.sessionId ? { thread: meta.threadId, root: meta.sessionId } : null;
}
