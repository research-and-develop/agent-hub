import type { ParseArgsConfig } from 'node:util';

import type { HubContext } from '../core/context';
import type { CliIo } from './io';

type Options = NonNullable<ParseArgsConfig['options']>;

export interface ParsedArgs {
  values: Record<string, string | boolean | (string | boolean)[] | undefined>;
  positionals: string[];
}

/** One `hub <name>` subcommand. Returns the process exit code. */
export interface CliCommand {
  name: string;
  summary: string;
  options: Options;
  run(args: ParsedArgs, ctx: HubContext, io: CliIo): number | Promise<number>;
}
