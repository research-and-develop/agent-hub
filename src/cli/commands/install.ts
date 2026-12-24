/**
 * `hub install claude [--scope user|local|project] [--node node|<path>]
 * [--no-doorbell] [--no-allow] [--dry-run]` and
 * `hub uninstall claude [--scope …] [--dry-run]`: wire
 * agent-hub into Claude Code (its MCP server, hooks and allow rule) or take it
 * out again. The work is in
 * src/cli/install/run.ts; these parse argv and pick the agent.
 */
import { DEFAULT_INSTALL_SCOPE, InstallScope, NodeCommand, parseOrThrow } from '../../core/schemas';
import { HubError } from '../../core/errors';
import type { HubContext } from '../../core/context';
import type { CliCommand, ParsedArgs } from '../command';
import { defaultInstallDeps, type InstallDeps } from '../install/deps';
import { runInstall, runUninstall } from '../install/run';

export type DepsFor = (ctx: HubContext) => InstallDeps;
const defaults: DepsFor = (ctx) => defaultInstallDeps(ctx.env);

const SUPPORTED = ['claude'];
const SCOPE_USAGE = ' [--scope user|local|project]';
const INSTALL_USAGE = ' [--node node|<path>] [--no-doorbell] [--no-allow]';

function agentOf(verb: string, { positionals }: ParsedArgs): void {
  const [agent, ...extra] = positionals;
  if (agent === undefined || !SUPPORTED.includes(agent) || extra.length > 0) {
    throw new HubError('INVALID_INPUT', `usage: hub ${verb} claude${SCOPE_USAGE}${verb === 'install' ? INSTALL_USAGE : ''} [--dry-run] (supported agents: ${SUPPORTED.join(', ')})`);
  }
}

export function makeInstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'install',
    summary: `Wire agent-hub into an agent: hub install claude${SCOPE_USAGE}${INSTALL_USAGE} [--dry-run].`,
    options: { scope: { type: 'string' }, node: { type: 'string' }, 'no-doorbell': { type: 'boolean' }, 'no-allow': { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
    run(args, ctx, io) {
      agentOf('install', args);
      const scope = args.values.scope === undefined ? DEFAULT_INSTALL_SCOPE : parseOrThrow(InstallScope, args.values.scope, '--scope');
      return runInstall(ctx, io, depsFor(ctx), {
        scope,
        node: args.values.node === undefined ? null : parseOrThrow(NodeCommand, args.values.node, '--node'),
        dryRun: args.values['dry-run'] === true,
        doorbell: args.values['no-doorbell'] !== true,
        allow: args.values['no-allow'] !== true,
      });
    },
  };
}

export function makeUninstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'uninstall',
    summary: 'Take agent-hub out of an agent, every scope or one: hub uninstall claude [--scope user|local|project] [--dry-run].',
    options: { scope: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    run(args, ctx, io) {
      agentOf('uninstall', args);
      const scope = args.values.scope === undefined ? null : parseOrThrow(InstallScope, args.values.scope, '--scope');
      return runUninstall(ctx, io, depsFor(ctx), { scope, dryRun: args.values['dry-run'] === true });
    },
  };
}

export const install = makeInstall();
export const uninstall = makeUninstall();
