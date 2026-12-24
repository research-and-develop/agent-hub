/**
 * The delivery level each verified Claude Code version supports. A level
 * holds from the first version it was verified on; a version this table
 * can't read, or one older than every entry, is `pull` (never a guess).
 *
 * Raise a level only after verifying it on a real version, with recorded
 * fixtures (`fixtures/<version>/`), or a recorded probe (the plan's F0 table).
 */
import type { DeliveryLevel, HarnessVersion } from '../../core/schemas';
import { atLeast, levelFor, parseVersion, type VerifiedLevel, type Version } from '../shared/version';

export const VERIFIED: readonly VerifiedLevel[] = [
  { level: 'turn-end', since: [2, 1, 352], evidence: 'F0 2026-12-18: SessionStart, UserPromptSubmit, PostToolUse, Stop fire with recorded payloads' },
  { level: 'idle-wake', since: [2, 1, 353], evidence: 'F0 step 2 2026-12-21: an idle async + asyncRewake Stop hook exiting 2 starts a turn' },
];

export const claudeCapability = (version: HarnessVersion | null): DeliveryLevel => levelFor(version, VERIFIED);

/**
 * From here on a UserPromptSubmit hook was seen to name the session
 * (`sessionTitle`, 2026-12-24; the changelog has it since 2.1.94). An older
 * or unreadable version isn't asked to.
 */
export const SETS_TITLES_SINCE: Version = [2, 1, 358];

export function setsTitles(version: HarnessVersion | null): boolean {
  const v = version === null ? null : parseVersion(version);
  return v !== null && atLeast(v, SETS_TITLES_SINCE);
}
