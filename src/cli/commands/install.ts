/**
 * `hub install claude [--scope user|local|project] [--node node|<path>]
 * [--no-doorbell] [--no-allow] [--dry-run]`,
 * `hub install codex [--node node|<path>] [--no-doorbell] [--no-allow] [--update]
 * [--dry-run]`, and `hub uninstall claude [--scope …] [--dry-run]`,
 * `hub uninstall codex [--dry-run]`: wire agent-hub into an agent (its MCP server,
 * hooks and the rule that lets hub tools run) or take it out again. The work is in
 * src/cli/install/run.ts (Claude Code) and src/cli/install/codex/; these parse argv
 * and pick the agent.
 */
import { DEFAULT_INSTALL_SCOPE, InstallScope, NodeCommand, parseOrThrow } from '../../core/schemas';
import { HubError } from '../../core/errors';
import type { HubContext } from '../../core/context';
import type { CliCommand, ParsedArgs } from '../command';
import { runCodexInstall } from '../install/codex/run';
import { runCodexUninstall } from '../install/codex/uninstall';
import { defaultInstallDeps, type InstallDeps } from '../install/deps';
import { runInstall, runUninstall } from '../install/run';

export type DepsFor = (ctx: HubContext) => InstallDeps;
const defaults: DepsFor = (ctx) => defaultInstallDeps(ctx.env);

const SCOPE_USAGE = ' [--scope user|local|project]';
const INSTALL_USAGE = ' [--node node|<path>] [--no-doorbell] [--no-allow]';
const USAGE = {
  install: { claude: `hub install claude${SCOPE_USAGE}${INSTALL_USAGE} [--dry-run]`, codex: `hub install codex${INSTALL_USAGE} [--update] [--dry-run]` },
  uninstall: { claude: `hub uninstall claude${SCOPE_USAGE} [--dry-run]`, codex: 'hub uninstall codex [--dry-run]' },
};

function agentOf(verb: keyof typeof USAGE, { positionals }: ParsedArgs): 'claude' | 'codex' {
  const [agent, ...extra] = positionals;
  if ((agent === 'claude' || agent === 'codex') && extra.length === 0) return agent;
  throw new HubError('INVALID_INPUT', `usage: ${USAGE[verb].claude}, or ${USAGE[verb].codex} (supported agents: claude, codex)`);
}

const scopeOf = ({ values }: ParsedArgs) => (values.scope === undefined ? null : parseOrThrow(InstallScope, values.scope, '--scope'));

function onlyUserScope(args: ParsedArgs): void {
  const scope = scopeOf(args);
  if (scope === null || scope === 'user') return;
  throw new HubError('INVALID_INPUT', `--scope ${scope} isn't there for Codex: agent-hub is installed once, in the user's Codex home, for every project. Nothing was changed. Leave out --scope.`);
}

export function makeInstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'install',
    summary: `Wire agent-hub into an agent: ${USAGE.install.claude}, or ${USAGE.install.codex}.`,
    options: {
      scope: { type: 'string' },
      node: { type: 'string' },
      'no-doorbell': { type: 'boolean' },
      'no-allow': { type: 'boolean' },
      update: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
    run(args, ctx, io) {
      const { values } = args;
      const agent = agentOf('install', args);
      const options = {
        node: values.node === undefined ? null : parseOrThrow(NodeCommand, values.node, '--node'),
        dryRun: values['dry-run'] === true,
        doorbell: values['no-doorbell'] !== true,
        allow: values['no-allow'] !== true,
      };
      if (agent === 'codex') {
        onlyUserScope(args);
        return runCodexInstall(ctx, io, depsFor(ctx), { ...options, update: values.update === true });
      }
      if (values.update === true) throw new HubError('INVALID_INPUT', '--update is for hub install codex. For Claude Code, run hub install claude again: that updates it.');
      return runInstall(ctx, io, depsFor(ctx), { ...options, scope: scopeOf(args) ?? DEFAULT_INSTALL_SCOPE });
    },
  };
}

export function makeUninstall(depsFor: DepsFor = defaults): CliCommand {
  return {
    name: 'uninstall',
    summary: `Take agent-hub out of an agent: ${USAGE.uninstall.claude} (every scope, or one), or ${USAGE.uninstall.codex}.`,
    options: { scope: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    run(args, ctx, io) {
      const agent = agentOf('uninstall', args);
      const dryRun = args.values['dry-run'] === true;
      if (agent === 'codex') {
        onlyUserScope(args);
        return runCodexUninstall(io, depsFor(ctx), { dryRun });
      }
      return runUninstall(ctx, io, depsFor(ctx), { scope: scopeOf(args), dryRun });
    },
  };
}

export const install = makeInstall();
export const uninstall = makeUninstall();
