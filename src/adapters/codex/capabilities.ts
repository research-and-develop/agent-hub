/** What each Codex version can do. Every number here was seen on a real Codex (`scripts/probe-codex/`), never guessed. */
import { atLeast, parseVersion, type Version } from '../shared/version';

/**
 * From here on every tool call names its thread and the thread's root session
 * (`_meta.threadId`, `_meta.sessionId`), and hooks can call a tool the model
 * doesn't see. An older or unreadable version is treated like any other client.
 */
export const CALLERS_SINCE: Version = [0, 179, 0];

export function namesItsCallers(version: string | undefined): boolean {
  const v = version === undefined ? null : parseVersion(version);
  return v !== null && atLeast(v, CALLERS_SINCE);
}
