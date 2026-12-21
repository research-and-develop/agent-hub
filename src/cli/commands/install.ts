/**
 * `hub install claude [--scope local|project|user] [--no-doorbell] [--dry-run]` and
 * `hub uninstall claude [--dry-run]`: wire agent-hub into Claude Code (its
 * MCP server and hooks) or take it out again. The work is in
 * src/cli/install/run.ts; these parse argv and pick the agent.
 */
import { DEFAULT_INSTALL_SCOPE, InstallScope, parseOrThrow } from '../../core/schemas';
import { HubError } from '../../core/errors';
import type { HubContext } from '../../core/context';
import type { CliCommand, ParsedArgs } from '../command';
import { defaultInstallDeps, type InstallDeps } from '../install/deps';
import { runInstall, runUninstall } from '../install/run';

export type DepsFor = (ctx: HubContext) => InstallDeps;
const defaults: DepsFor = (ctx) => defaultInstallDeps(ctx.env);

const SUPPORTED = ['claude'];

function agentOf(verb: string, { positionals }: ParsedArgs): void {
  const [agent, ...extra] = positionals;
  if (agent === undefined || !SUPPORTED.includes(agent) || extra.length > 0) {
    throw new HubError('INVALID_INPUT', `usage: hub ${verb} claude${verb === 'install' ? ' [--scope local|project|user] [--no-doorbell]' : ''} [--dry-run] (supported agents: ${SUPPORTED.join(', ')})`);
  }
}

export function makeInstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'install',
    summary: 'Wire agent-hub into an agent: hub install claude [--scope local|project|user] [--no-doorbell] [--dry-run].',
    options: { scope: { type: 'string' }, 'no-doorbell': { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
    run(args, ctx, io) {
      agentOf('install', args);
      const scope = args.values.scope === undefined ? DEFAULT_INSTALL_SCOPE : parseOrThrow(InstallScope, args.values.scope, '--scope');
      return runInstall(ctx, io, depsFor(ctx), {
        scope,
        dryRun: args.values['dry-run'] === true,
        doorbell: args.values['no-doorbell'] !== true,
      });
    },
  };
}

export function makeUninstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'uninstall',
    summary: 'Take agent-hub out of an agent, every scope: hub uninstall claude [--dry-run].',
    options: { 'dry-run': { type: 'boolean' } },
    run(args, ctx, io) {
      agentOf('uninstall', args);
      return runUninstall(ctx, io, depsFor(ctx), { dryRun: args.values['dry-run'] === true });
    },
  };
}

export const install = makeInstall();
export const uninstall = makeUninstall();
