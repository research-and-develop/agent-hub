/**
 * The delivery level each verified Claude Code version supports. A level
 * holds from the first version it was verified on; a version this table
 * can't read, or one older than every entry, is `pull` (never a guess).
 *
 * Raise a level only after verifying it on a real version, with recorded
 * fixtures (`fixtures/<version>/`), or a recorded probe (the plan's F0 table).
 */
import type { DeliveryLevel, HarnessVersion } from '../../core/schemas';
import { levelFor, type VerifiedLevel } from '../shared/version';

export const VERIFIED: readonly VerifiedLevel[] = [
  { level: 'turn-end', since: [2, 1, 352], evidence: 'F0 2026-12-18: SessionStart, UserPromptSubmit, PostToolUse, Stop fire with recorded payloads' },
  { level: 'idle-wake', since: [2, 1, 353], evidence: 'F0 step 2 2026-12-21: an idle async + asyncRewake Stop hook exiting 2 starts a turn' },
];

export const claudeCapability = (version: HarnessVersion | null): DeliveryLevel => levelFor(version, VERIFIED);
