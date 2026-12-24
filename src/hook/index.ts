/**
 * Entry point of dist/hook.js, run by a harness on its hook events:
 * `node <abs>/dist/hook.js claude <event>`. Its own entry, not a `hub`
 * subcommand: `hub` exits 2 on a bad flag, and 2 blocks the agent.
 *
 * The exit code is 0 (`process.exitCode`, never `process.exit()`, so stdout
 * drains), except for a resolved wake from an async hook (`run.ts`): then
 * stderr is exactly the wake text and the code is 2. Log lines are held
 * until the end and dropped on a wake. The code is assigned last.
 */
import './requireNode'; // first: on an older Node nothing below may run

import { createLogger } from '../core/log';
import { Pid } from '../core/schemas';
import { createHookContext } from '../adapters/shared/hookContext';
import { heldStderr, processHookIo, writeWake } from './io';
import { runHook } from './run';

process.exitCode = 0;
const held = heldStderr();
const log = createLogger('agent-hub:hook', { sink: held.sink });
const exit = await runHook(process.argv.slice(2), {
  io: processHookIo,
  env: process.env,
  ppid: Pid.safeParse(process.ppid).data ?? null,
  log,
  openContext: (cwd) => createHookContext(cwd, { env: process.env, log }),
});
if (exit.exitCode === 2) writeWake(exit.wake);
else held.flush();
process.exitCode = exit.exitCode;
