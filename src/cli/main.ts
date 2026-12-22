/**
 * `hub` CLI dispatcher. Pure function of (argv, ctx, io) → exit code, so it
 * is tested without spawning a process; src/cli/index.ts is the thin entry.
 *
 * Hooks are their own entry (dist/hook.js), not a subcommand: a bad flag here
 * exits 2, which would block a Claude Code hook. Each command is one file in
 * ./commands and one entry in COMMANDS.
 */
import { parseArgs } from 'node:util';

import type { HubContext } from '../core/context';
import { isHubError } from '../core/errors';
import { HUB_VERSION } from '../core/version';
import type { CliCommand } from './command';
import { agents } from './commands/agents';
import { install, uninstall } from './commands/install';
import { status } from './commands/status';
import { wait } from './commands/wait';
import { whoOwns } from './commands/whoOwns';
import type { CliIo } from './io';

export const COMMANDS: readonly CliCommand[] = [status, agents, whoOwns, wait, install, uninstall];

function usage(io: CliIo): void {
  io.out(`agent-hub ${HUB_VERSION} — coordination hub for the coding agents on this machine\n`);
  io.out('usage: hub <command> [options]\n');
  for (const c of COMMANDS) io.out(`  ${c.name.padEnd(10)} ${c.summary}`);
  io.out('\n  --help     show this help\n  --version  print the version');
}

export async function main(argv: string[], ctx: HubContext, io: CliIo): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === '--help' || name === '-h' || name === 'help') {
    usage(io);
    return name === undefined ? 1 : 0;
  }
  if (name === '--version' || name === '-v') {
    io.out(HUB_VERSION);
    return 0;
  }
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    io.err(`hub: unknown command "${name}". Run "hub --help".`);
    return 2;
  }
  try {
    const args = parseArgs({ args: rest, options: command.options, allowPositionals: true, strict: true });
    return await command.run(args, ctx, io);
  } catch (e) {
    if (isHubError(e)) {
      io.err(`hub ${name}: ${e.code}: ${e.message}`);
      return 1;
    }
    if (e instanceof TypeError && 'code' in e && String(e.code).startsWith('ERR_PARSE_ARGS')) {
      io.err(`hub ${name}: ${e.message}`);
      return 2;
    }
    ctx.log.error('command failed unexpectedly', { command: name, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    io.err(`hub ${name}: INTERNAL: unexpected error (run with AGENT_HUB_LOG_LEVEL=debug for details)`);
    return 1;
  } finally {
    ctx.close();
  }
}
