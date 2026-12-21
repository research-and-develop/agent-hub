/**
 * Entry point of dist/hook.js, run by a harness on its hook events:
 * `node <abs>/dist/hook.js claude <event>`. Its own entry, not a `hub`
 * subcommand: `hub` exits 2 on a bad flag, and 2 blocks the agent.
 * The exit code is always 0 (`process.exitCode`, never `process.exit()`,
 * so stdout drains).
 */
import { createLogger } from '../core/log';
import { Pid } from '../core/schemas';
import { createHookContext } from './context';
import { processHookIo } from './io';
import { runHook } from './run';

process.exitCode = 0;
const log = createLogger('agent-hub:hook');
await runHook(process.argv.slice(2), {
  io: processHookIo,
  env: process.env,
  ppid: Pid.safeParse(process.ppid).data ?? null,
  log,
  openContext: (cwd) => createHookContext(cwd, { env: process.env, log }),
});
process.exitCode = 0;
