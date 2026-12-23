/**
 * Time datatypes. Storage is ALWAYS integer epoch milliseconds (UTC, no
 * timezone to get wrong); ISO strings and "15m"-style durations exist only at
 * the edges, through codecs that convert both ways.
 */
import { z } from '../z';

export const EpochMs = z.int('must be an integer epoch-milliseconds timestamp').nonnegative().brand<'EpochMs'>();
export type EpochMs = z.output<typeof EpochMs>;

export const nowMs = (): EpochMs => EpochMs.parse(Date.now());

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** Date.parse alone would roll "2026-02-30" over into March. */
function isIsoWithOffset(s: string): boolean {
  const [, year, month, day] = ISO_RE.exec(s) ?? [];
  if (year === undefined) return false;
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCDate() === Number(day);
}

/** ISO-8601 with an explicit offset ⇄ EpochMs. A zone-less time is ambiguous, so it is refused. */
export const IsoTimestamp = z.codec(
  z.string().refine(isIsoWithOffset, 'must be an ISO-8601 timestamp with an offset, e.g. "2026-10-01T12:30:00Z"'),
  EpochMs,
  {
    decode: (iso) => Date.parse(iso),
    encode: (ms) => new Date(ms).toISOString(),
  },
);

/** Where callers may give either form: epoch ms or an ISO string. */
export const TimestampInput = z.union([EpochMs, IsoTimestamp]);

// ---------- durations ----------

const UNITS = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1_000],
  ['ms', 1],
] as const;
const UNIT_MS: Record<string, number> = Object.fromEntries(UNITS);
const DURATION_RE = /^(?:\d+(?:ms|s|m|h|d))+$/;
const DURATION_PART_RE = /(\d+)(ms|s|m|h|d)/g;

/** "90s" | "15m" | "1h30m" | "500ms" → milliseconds, or null if malformed. */
export function parseDurationString(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (!DURATION_RE.test(s)) return null;
  let total = 0;
  for (const [, n, unit] of s.matchAll(DURATION_PART_RE)) total += Number(n) * (UNIT_MS[unit ?? ''] ?? 0);
  return Number.isSafeInteger(total) ? total : null;
}

/** Milliseconds → the shortest compound string ("1h30m", "45s", "0ms"). */
export function formatDuration(ms: number): string {
  if (ms === 0) return '0ms';
  let rest = ms;
  let out = '';
  for (const [unit, size] of UNITS) {
    const n = Math.floor(rest / size);
    if (n > 0) {
      out += `${n}${unit}`;
      rest -= n * size;
    }
  }
  return out;
}

/**
 * A bounded duration. Accepts "15m"-style strings OR a number of
 * milliseconds; decodes to DurationMs; encodes back to the compact string.
 * Bounds are part of the type so every use site states its own limits
 * (a claim TTL and a question's wait are different things).
 */
export function duration(bounds: { min: number; max: number }) {
  return z
    .codec(
      z.union([z.string(), z.number()]),
      z
        .int()
        .min(bounds.min, `must be at least ${formatDuration(bounds.min)}`)
        .max(bounds.max, `must be at most ${formatDuration(bounds.max)}`)
        .brand<'DurationMs'>(),
      {
        decode: (v, ctx) => {
          const ms = typeof v === 'number' ? v : parseDurationString(v);
          if (ms === null) {
            ctx.addIssue({ message: 'must be a duration like "90s", "15m", "2h" or "1h30m", or a number of milliseconds' });
            return z.NEVER;
          }
          return ms;
        },
        encode: (ms) => formatDuration(ms),
      },
    )
    .meta({
      description: `A duration between ${formatDuration(bounds.min)} and ${formatDuration(bounds.max)}: "90s", "15m", "1h30m", or milliseconds.`,
    });
}

/** Any bounded duration's decoded value (they all share the DurationMs brand). */
export type DurationMs = z.output<ReturnType<typeof duration>>;
