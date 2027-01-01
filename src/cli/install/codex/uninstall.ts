/**
 * `hub uninstall codex`: our hooks out of hooks.json, then `codex mcp remove`, which
 * takes the whole entry, whatever the user added to it. The approvals Codex keeps for
 * our hooks stay in its config: they name hooks that are gone.
 */
import { withoutOurHooks } from '../../../adapters/codex/install';
import { MCP_SERVER_NAME } from '../../../adapters/codex/mcpServer';
import { HubError } from '../../../core/errors';
import type { CliIo } from '../../io';
import type { InstallDeps } from '../deps';
import { applyHooks, hooksSummary, movedNote, planHooks } from './plan';

const REMOVE = ['mcp', 'remove', MCP_SERVER_NAME];
const SHOWN = `codex ${REMOVE.join(' ')}`;

export async function runCodexUninstall(io: CliIo, deps: InstallDeps, { dryRun }: { dryRun: boolean }): Promise<number> {
  const hooks = planHooks(deps, withoutOurHooks);
  io.out(`hub uninstall codex${dryRun ? ' (dry run: nothing is changed)' : ''}`);
  io.out(`  hooks: ${hooksSummary(hooks)}`);
  io.out(`  mcp:   ${SHOWN} (if there)`);
  for (const line of movedNote(hooks)) io.out(line);
  if (dryRun) return 0;

  const exe = deps.codex.locate();
  if (exe === null) {
    io.err('hub uninstall: there is no codex on PATH, so nothing was changed. Remove the MCP server yourself:');
    io.err(`  ${SHOWN}`);
    io.err('then re-run hub uninstall codex to remove the hooks.');
    return 1;
  }
  applyHooks(deps, hooks);
  // Exit 0 also when there is no such server.
  const run = deps.exists(deps.codexHome) ? await deps.codex.run(exe, REMOVE) : null;
  if (run !== null && (run.kind === 'timeout' || run.status !== 0)) {
    const why = run.kind === 'timeout' ? 'no answer' : `exit ${run.status}: ${run.output}`;
    throw new HubError('EXTERNAL_FAILED', `The hooks are gone, but ${SHOWN} failed (${why}). Run it yourself.`);
  }
  io.out('Uninstalled. Running Codex sessions keep the hub tools until they are restarted.');
  return 0;
}
