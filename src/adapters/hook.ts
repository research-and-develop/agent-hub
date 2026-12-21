/**
 * What `dist/hook.js` gives an adapter, and what it gets back. The entry
 * (src/hook/) owns the process: stdin, stdout, exit code, the hub context.
 * An adapter owns the meaning: payload schemas, session lookup, the output.
 */
import type { HubContext } from '../core/context';
import type { Logger } from '../core/log';
import type { AbsolutePath, Pid } from '../core/schemas';

export interface HookDeps {
  env: NodeJS.ProcessEnv;
  /** The hook process's parent (the harness, for an exec-form hook). */
  ppid: Pid | null;
  log: Logger;
  /** A hub context for the payload's cwd: opens without creating or migrating, never spawns git. */
  openContext(cwd: AbsolutePath): HubContext;
}

/** A long-running hook's verdict: wake the agent with this text (stderr, exit 2), or nothing (exit 0). */
export interface HookWake {
  wake: string;
}

/**
 * One JSON object for stdout, or null for no output. Throwing is allowed: the
 * entry fails open. Only an async hook (the doorbell) returns a Promise, and
 * only its resolved `HookWake` makes the entry exit 2.
 */
export type HookAdapter = (
  event: string,
  input: unknown,
  deps: HookDeps,
) => Record<string, unknown> | null | Promise<HookWake | null>;
