/**
 * `hook.js <agent> <event>`: one JSON object on stdout or nothing, and the
 * process always exits 0. Exit 2 would BLOCK a PreToolUse or
 * UserPromptSubmit, so every failure (unknown agent or event, extra flags,
 * bad payload, no hub, a bug) fails open: no output, a log line on stderr.
 */
import { claudeHook } from '../adapters/claude/dispatch';
import type { HookAdapter, HookDeps } from '../adapters/hook';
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

export async function runHook(argv: readonly string[], opts: RunHookOptions): Promise<void> {
  try {
    const [agent, event, ...extra] = argv;
    const adapter = agent === undefined ? undefined : (opts.adapters ?? ADAPTERS)[agent];
    if (!adapter || event === undefined || extra.length > 0) {
      opts.log.debug('hook invocation not handled', { argv: [...argv] });
      return;
    }
    const input = parseHookInput(await opts.io.readAll());
    if (input === null) {
      opts.log.debug('hook input is not JSON', { agent, event });
      return;
    }
    const output = adapter(event, input, { env: opts.env, ppid: opts.ppid, log: opts.log, openContext: opts.openContext });
    if (output !== null) opts.io.write(JSON.stringify(output));
  } catch (e) {
    opts.log.warn('hook failed; no output (fail open)', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
}
