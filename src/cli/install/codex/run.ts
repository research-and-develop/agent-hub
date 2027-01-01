/**
 * `hub install codex`, end to end. Always for the user: Codex's home is one folder.
 *
 * In this order, so a failure leaves what was there working:
 *   1. read `codex --version` and hooks.json; through a `codex app-server`, the
 *      user's config.toml; run the Node to record once. A Node that won't do, or a
 *      hooks.json we can't edit safely → refuse, nothing changed;
 *   2. print the plan (`--dry-run` stops here);
 *   3. Codex writes the keys of our MCP entry that differ;
 *   4. hooks.json; if that fails, the earlier keys are put back;
 *   5. ask Codex which hooks it lists and which the user has to approve.
 * Without a `codex`, or when it refuses our keys: the entry to paste, nothing written.
 *
 * `--update` (`npm run update:live`) refreshes an install that is there, with the
 * choices it was made with. Without hooks of ours there is none to refresh: an MCP
 * entry alone may be one the user wrote.
 */
import path from 'node:path';

import { CALLERS_SINCE, namesItsCallers } from '../../../adapters/codex/capabilities';
import { HOOK_COUNT, withOurHooks, withoutOurHooks } from '../../../adapters/codex/install';
import { configWarnings, entryBlock, entryEdits, entryKeys, keptChoices, ourEntry, undoEdits, type ConfigEdit } from '../../../adapters/codex/mcpEntry';
import { versionInOutput } from '../../../adapters/shared/version';
import type { HubContext } from '../../../core/context';
import { HubError } from '../../../core/errors';
import type { NodeCommand } from '../../../core/schemas';
import type { CliIo } from '../../io';
import { CODEX_NODE, chooseNode } from '../chooseNode';
import type { InstallDeps } from '../deps';
import type { CodexApp, UserConfig } from './appServer';
import { approvalLines, readApprovals } from './approvals';
import { backgroundNote } from './background';
import { applyHooks, hooksSummary, movedNote, planHooks, type HooksPlan } from './plan';

export interface CodexInstallOptions {
  node: NodeCommand | null;
  dryRun: boolean;
  doorbell: boolean;
  allow: boolean;
  update: boolean;
}

const TIMEOUT_MS = 20_000;
const OLDEST = CALLERS_SINCE.join('.');
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whether this Codex can run our hooks; `note` says why not. */
async function hookSupport(deps: InstallDeps, exe: string): Promise<{ version: string; hooks: boolean; note: string | null }> {
  const run = await deps.codex.run(exe, ['--version']);
  const version = run.kind === 'exited' && run.status === 0 ? versionInOutput(run.output) : null;
  if (version === null) {
    const why = run.kind === 'timeout' ? 'no answer' : run.output || `exit ${run.status}`;
    return { version: 'version unknown', hooks: false, note: `note: no hooks: couldn't read the Codex version (${why}). Codex gets the hub tools only.` };
  }
  if (namesItsCallers(version)) return { version, hooks: true, note: null };
  return { version, hooks: false, note: `note: no hooks: Codex ${version} is older than ${OLDEST}, the first version they work on. It gets the hub tools only. Update Codex, then re-run hub install codex.` };
}

export async function runCodexInstall(ctx: HubContext, io: CliIo, deps: InstallDeps, opts: CodexInstallOptions): Promise<number> {
  const mcpJs = path.join(deps.distDir, 'mcp.js');
  if (!deps.exists(mcpJs)) {
    throw new HubError('NOT_FOUND', `No mcp.js beside this hub.js (${deps.distDir}). Run "npm run build" in agent-hub, then run install with node <agent-hub>/dist/hub.js.`);
  }
  const home = deps.codexHome;
  const config = path.join(home, 'config.toml');
  const exe = deps.codex.locate();
  /** Nothing of ours was written: say what to add by hand. */
  const byHand = (why: string, node: NodeCommand): number => {
    io.err(`hub install: ${why}. Nothing else was changed. To add the MCP server yourself, put this into ${config}:`);
    for (const line of entryBlock(entryKeys(null, { ...opts, node, mcpJs }))) io.err(`  ${line}`);
    io.err('then re-run hub install codex to write the hooks.');
    return 1;
  };
  if (opts.update) {
    const why = exe === null ? 'there is no codex on PATH' : planHooks(deps, withoutOurHooks).before === 0 ? 'agent-hub is not installed for Codex' : null;
    if (why !== null) {
      io.out(`hub install codex --update: ${why}, so there is nothing to update.`);
      return 0;
    }
  }
  if (exe === null) {
    return byHand('there is no codex on PATH', chooseNode(deps, ctx.cwd, opts.node, null, CODEX_NODE).command);
  }
  if (!deps.exists(home)) {
    throw new HubError('NOT_FOUND', `Codex has no folder ${home} yet, so nothing was changed. Start codex once, then re-run hub install codex.`);
  }
  const support = await hookSupport(deps, exe);
  const hooks = planHooks(deps, support.hooks ? withOurHooks : withoutOurHooks);

  let app: CodexApp;
  try {
    app = await deps.codex.open(exe, home, TIMEOUT_MS);
  } catch (e) {
    return byHand(reason(e), opts.node ?? deps.node);
  }
  try {
    let user: UserConfig;
    try {
      user = await app.readConfig();
    } catch (e) {
      throw new HubError('EXTERNAL_FAILED', `Codex couldn't read its config: ${reason(e)}. Nothing was changed. Fix that, then re-run hub install codex.`);
    }
    const entry = ourEntry(user.config);
    const kept = keptChoices(entry);
    const node = chooseNode(deps, ctx.cwd, opts.node, kept.node, CODEX_NODE);
    const doorbell = opts.doorbell && (!opts.update || kept.doorbell);
    const allow = opts.allow && (!opts.update || kept.allow);
    const edits = entryEdits(entry, entryKeys(entry, { node: node.command, mcpJs, doorbell, allow }));

    io.out(`hub install codex${opts.update ? ' --update' : ''}${opts.dryRun ? ' (dry run: nothing is changed)' : ''}`);
    io.out(`  codex: ${support.version} (${exe})`);
    io.out(`  node:  ${node.shown}`);
    if (node.earlier) io.out(`         ${node.earlier}`);
    const keys = edits.map((e) => e.keyPath.split('.').at(-1)).join(', ');
    io.out(`  mcp:   ${config}: ${edits.length === 0 ? 'unchanged' : entry === null ? 'add [mcp_servers.agent-hub]' : `set ${keys} in [mcp_servers.agent-hub]`}`);
    io.out(`  hooks: ${hooksSummary(hooks)}`);
    if (support.hooks) io.out(doorbell ? '  wake:  a question or an answer starts a turn in an idle session (--no-doorbell leaves it out)' : '  wake:  off: an idle session sees messages at its next prompt');
    io.out(allow ? '  allow: every hub tool runs without a prompt (--no-allow leaves it out)' : '  allow: no rule; Codex asks as its own settings say');
    const note = support.note ?? backgroundNote(deps, support.version);
    if (note !== null) io.out(note);
    for (const line of movedNote(hooks)) io.out(line);
    for (const w of configWarnings(user.config, mcpJs, support.hooks)) io.out(`warning: ${w}`);
    if (hooks.before === 0 && hooks.after > 0) {
      io.out(`note: an app with its own, older Codex (an editor extension, say) that uses ${home} too ignores all of hooks.json if it is older than ${OLDEST}, your own hooks included. Keep it up to date.`);
    }
    if (node.note) io.out(node.note);
    if (opts.dryRun) return 0;

    if (edits.length > 0) {
      let written: Awaited<ReturnType<CodexApp['writeConfig']>>;
      try {
        written = await app.writeConfig(edits, user.version);
      } catch (e) {
        return byHand(`Codex didn't write the MCP entry: ${reason(e)}`, node.command);
      }
      if (written.note) io.out(`warning: another Codex config overrides part of this: ${written.note}`);
      await writeHooks(io, deps, app, hooks, { undo: undoEdits(entry, edits), version: written.version });
    } else {
      await writeHooks(io, deps, app, hooks, null);
    }
    await reportApprovals(io, app, home, support.hooks);
    io.out(edits.length === 0 && hooks.action === 'none' ? 'Already installed; nothing was changed.' : 'Installed. Running Codex sessions keep what they started with: restart them to use this.');
    return 0;
  } finally {
    await app.close();
  }
}

async function writeHooks(io: CliIo, deps: InstallDeps, app: CodexApp, hooks: HooksPlan, earlier: { undo: ConfigEdit[]; version: string } | null): Promise<void> {
  try {
    applyHooks(deps, hooks);
  } catch (e) {
    if (earlier !== null) {
      io.err(`hub install: writing ${hooks.file} failed; putting the MCP entry back as it was.`);
      try {
        await app.writeConfig(earlier.undo, earlier.version);
      } catch (e2) {
        io.err(`hub install: that failed too: ${reason(e2)}. Run hub install codex again, or take the entry out: codex mcp remove agent-hub`);
      }
    }
    throw e;
  }
}

/** What's installed works without this answer, so a failure here is only said. */
async function reportApprovals(io: CliIo, app: CodexApp, home: string, hooks: boolean): Promise<void> {
  if (!hooks) return;
  try {
    const lines = approvalLines(await readApprovals(app, home));
    for (const line of lines.length > 0 ? lines : [`All ${HOOK_COUNT} hooks are approved in Codex.`]) io.out(line);
  } catch (e) {
    io.out(`note: couldn't ask Codex which hooks are approved (${reason(e)}); hub status asks again.`);
  }
}
