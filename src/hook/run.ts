/**
 * `hook.js <agent> <event>`: one JSON object on stdout or nothing, and exit
 * 0. Exit 2 would BLOCK a PreToolUse or UserPromptSubmit, so every failure
 * (unknown agent or event, extra flags, bad payload, no hub, a bug) fails
 * open: no output, a log line on stderr.
 *
 * One exception: an adapter's async hook (Claude Code's doorbell, installed
 * only as an async Stop hook) may resolve to a wake; the entry then writes
 * its text to stderr and exits 2, which wakes the idle agent. Nothing else
 * ever exits 2.
 */
import { claudeHook } from '../adapters/claude/dispatch';
import type { HookAdapter, HookDeps, HookWake } from '../adapters/hook';
import type { Logger } from '../core/log';
import type { Pid } from '../core/schemas';
import { parseHookInput } from './input';
import type { HookIo } from './io';

export const ADAPTERS: Readonly<Record<string, HookAdapter>> = { claude: claudeHook };

export interface RunHookOptions {
  io: HookIo;
  env: NodeJS.ProcessEnv;
  ppid: Pid | null;
  log: Logger;
  openContext: HookDeps['openContext'];
  adapters?: Readonly<Record<string, HookAdapter>>;
}

/** How the entry exits: 0 with nothing on stderr but logs, or 2 with exactly the wake text. */
export type HookExit = { exitCode: 0; wake: null } | { exitCode: 2; wake: string };

const OK: HookExit = { exitCode: 0, wake: null };
const isWake = (v: unknown): v is HookWake =>
  typeof v === 'object' && v !== null && 'wake' in v && typeof v.wake === 'string' && v.wake.length > 0;

export async function runHook(argv: readonly string[], opts: RunHookOptions): Promise<HookExit> {
  try {
    const [agent, event, ...extra] = argv;
    const adapter = agent === undefined ? undefined : (opts.adapters ?? ADAPTERS)[agent];
    if (!adapter || event === undefined || extra.length > 0) {
      opts.log.debug('hook invocation not handled', { argv: [...argv] });
      return OK;
    }
    const input = parseHookInput(await opts.io.readAll());
    if (input === null) {
      opts.log.debug('hook input is not JSON', { agent, event });
      return OK;
    }
    const output = adapter(event, input, { env: opts.env, ppid: opts.ppid, log: opts.log, openContext: opts.openContext });
    if (output instanceof Promise) {
      const done = await output;
      return isWake(done) ? { exitCode: 2, wake: done.wake } : OK;
    }
    if (output !== null) opts.io.write(JSON.stringify(output));
  } catch (e) {
    opts.log.warn('hook failed; no output (fail open)', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
  return OK;
}
