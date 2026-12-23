/** Harness versions, and the delivery level a table of verified versions gives one. */
import { HarnessVersion, type DeliveryLevel } from '../../core/schemas';

export type Version = readonly [number, number, number];

/** One row of an adapter's capability table: this level was verified from this version on. */
export interface VerifiedLevel {
  level: DeliveryLevel;
  since: Version;
  evidence: string;
}

/** `2.1.352`, `2.1.352-beta.1` → [2, 1, 352]; anything else → null. */
export function parseVersion(v: string): Version | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export const atLeast = (v: Version, min: Version): boolean => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return (v[i] ?? 0) > (min[i] ?? 0);
  return true;
};

/** The last level in `table` (lowest first) this version reaches; an unreadable or older version is `pull`, never a guess. */
export function levelFor(version: HarnessVersion | null, table: readonly VerifiedLevel[]): DeliveryLevel {
  const v = version === null ? null : parseVersion(version);
  if (!v) return 'pull';
  let best: DeliveryLevel = 'pull';
  for (const entry of table) if (atLeast(v, entry.since)) best = entry.level;
  return best;
}

/** The version a CLI prints for `--version`, e.g. `2.1.353 (Claude Code)`; null when there is none. */
export function versionInOutput(output: string): HarnessVersion | null {
  const m = /\d+\.\d+\.\d+\S*/.exec(output);
  const parsed = m ? HarnessVersion.safeParse(m[0]) : null;
  return parsed?.success ? parsed.data : null;
}
