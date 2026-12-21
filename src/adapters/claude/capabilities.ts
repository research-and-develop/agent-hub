/**
 * The delivery level each verified Claude Code version supports. A level
 * holds from the first version it was verified on; a version this table
 * can't read, or one older than every entry, is `pull` (never a guess).
 *
 * Raise a level only after verifying it on a real version, with recorded
 * fixtures (`fixtures/<version>/`), or a recorded probe (the plan's F0 table).
 */
import type { DeliveryLevel, HarnessVersion } from '../../core/schemas';

type Version = readonly [number, number, number];

export const VERIFIED: readonly { level: DeliveryLevel; since: Version; evidence: string }[] = [
  { level: 'turn-end', since: [2, 1, 352], evidence: 'F0 2026-12-18: SessionStart, UserPromptSubmit, PostToolUse, Stop fire with recorded payloads' },
  { level: 'idle-wake', since: [2, 1, 353], evidence: 'F0 step 2 2026-12-21: an idle async + asyncRewake Stop hook exiting 2 starts a turn' },
];

/** `2.1.352`, `2.1.352-beta.1` → [2, 1, 352]; anything else → null. */
export function parseVersion(v: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const atLeast = (v: Version, min: Version): boolean => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return (v[i] ?? 0) > (min[i] ?? 0);
  return true;
};

export function claudeCapability(version: HarnessVersion | null): DeliveryLevel {
  const v = version === null ? null : parseVersion(version);
  if (!v) return 'pull';
  let best: DeliveryLevel = 'pull';
  for (const entry of VERIFIED) if (atLeast(v, entry.since)) best = entry.level;
  return best;
}
