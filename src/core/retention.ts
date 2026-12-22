/**
 * How long the hub keeps what is over: ended sessions, released claims and
 * quiet threads (pruned by `agents/prune.ts`, from the MCP heartbeat only).
 *
 * AGENT_HUB_RETENTION_DAYS: a positive integer; anything else is ignored with
 * a warning and the default applies. Sessions that never sent, received or
 * claimed anything (`claude -p` runs, mostly) go after a day regardless.
 */
export const DEFAULT_RETENTION_DAYS = 30;
export const QUIET_SESSION_RETENTION_DAYS = 1;
export const DAY_MS = 24 * 60 * 60_000;

export interface Retention {
  days: number;
  /** Why the env value was ignored, or null. */
  warning: string | null;
}

export function retentionFromEnv(env: NodeJS.ProcessEnv): Retention {
  const raw = env.AGENT_HUB_RETENTION_DAYS?.trim();
  if (!raw) return { days: DEFAULT_RETENTION_DAYS, warning: null };
  if (/^\d+$/.test(raw) && Number(raw) >= 1 && Number.isSafeInteger(Number(raw))) return { days: Number(raw), warning: null };
  return {
    days: DEFAULT_RETENTION_DAYS,
    warning: `AGENT_HUB_RETENTION_DAYS must be a positive whole number of days, not "${raw}"; using ${DEFAULT_RETENTION_DAYS}.`,
  };
}
