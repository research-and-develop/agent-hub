/** Human/agent-facing renderings shared by tool results and CLI output. */
import { formatDuration } from './schemas';

/** Elapsed or remaining time at whole-second resolution: "4m12s", "0s". */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds === 0 ? '0s' : formatDuration(seconds * 1000);
}

export const ago = (then: number, now: number) => `${formatAge(now - then)} ago`;
export const inFuture = (then: number, now: number) => (then > now ? `in ${formatAge(then - now)}` : 'now');

export const iso = (ms: number) => new Date(ms).toISOString();

/** "1 question" / "3 questions". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
