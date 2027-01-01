/**
 * `hub install claude` / `hub uninstall claude`, end to end.
 *
 * Install, in this order, so a failure leaves the old install working:
 *   1. read and parse every settings file involved, run the Node to record
 *      once (chooseNode.ts); a Node that won't do, or a file we can't edit
 *      safely → refuse, nothing changed;
 *   2. print the plan (`--dry-run` stops here);
 *   3. no `claude` on PATH → print the commands to run, stop, nothing written;
 *   4. MCP server into the target scope (`claude mcp remove`, then `add`);
 *   5. hooks and the allow rule into the target scope's settings file; if
 *      that fails the MCP entry is removed again;
 *   6. ours removed from the other scopes (a scope move), best-effort;
 *   7. after a user-scope install: name the projects that still have their own.
 * Uninstall removes ours from every scope, or from one (`--scope`): settings
 * files first, then MCP.
 */
import path from 'node:path';

import {
  isEmptySettings,
  isMcpNotFound,
  mcpAddArgs,
  mcpRemoveArgs,
  parseSettings,
  sameSettings,
  settingsFile,
  settingsText,
  plannedHooks,
  withOurHooks,
  withoutOurHooks,
  type HookCommand,
  type PlannedHook,
  type SettingsEdit,
} from '../../adapters/claude/install';
import { ALLOW_RULE, withAllowRule, withoutAllowRule, type AllowEdit } from '../../adapters/claude/permissions';
import type { HubContext } from '../../core/context';
import { HubError } from '../../core/errors';
import { InstallScope, type NodeCommand } from '../../core/schemas';
import type { CliIo } from '../io';
import { CLAUDE_NODE, chooseNode, type NodeChoice } from './chooseNode';
import type { InstallDeps } from './deps';
import { decideDoorbell } from './doorbellGate';
import { otherLocalInstalls } from './otherInstalls';
import type { FileSnapshot } from './settingsFile';
import { earlierNode, missingHookFiles, samePath, whereAmI, type Where } from './where';

const ALL_SCOPES = InstallScope.options;

interface FileEdit {
  scope: InstallScope;
  file: string;
  seen: FileSnapshot;
  next: SettingsEdit['settings'];
  added: number;
  removed: number;
  allow: AllowEdit['allow'];
  action: 'write' | 'remove' | 'none';
}

type Edit = (s: SettingsEdit['settings']) => SettingsEdit & Pick<AllowEdit, 'allow'>;

/** The allow rule first: re-adding hooks moves `hooks` last, so a re-install writes the same bytes. */
const adding = (cmd: HookCommand, planned: readonly PlannedHook[], allowRule: boolean): Edit => (s) => {
  const rule = allowRule ? withAllowRule(s) : withoutAllowRule(s);
  return { ...withOurHooks(rule.settings, cmd, planned), allow: rule.allow };
};
const removing: Edit = (s) => {
  const rule = withoutAllowRule(s);
  return { ...withoutOurHooks(rule.settings), allow: rule.allow };
};

function planFile(deps: InstallDeps, scope: InstallScope, file: string, edit: Edit): FileEdit {
  const seen = deps.fs.read(file);
  const before = parseSettings(seen.text, file);
  const { settings: next, added, removed, allow } = edit(before);
  const action = sameSettings(before, next) ? 'none' : isEmptySettings(next) ? 'remove' : 'write';
  return { scope, file, seen, next, added, removed, allow, action };
}

function applyFile(deps: InstallDeps, f: FileEdit): void {
  if (f.action === 'write') deps.fs.write(f.file, settingsText(f.next), f.seen);
  else if (f.action === 'remove') deps.fs.remove(f.file, f.seen);
}

/** What an edit does to our entries; the target's allow rule has its own line in the plan. */
function summary(f: FileEdit): string {
  if (f.action === 'none') return `${f.file}: unchanged`;
  const rule = f.allow === 'removed' ? ['remove our allow rule'] : [];
  if (f.action === 'remove') {
    return `${f.file}: ${[`remove ${f.removed} hook(s) of ours`, ...rule].join(', ')}; the file is then empty and is deleted (kept as .bak)`;
  }
  return `${f.file}: ${[...(f.added ? [`add ${f.added} hook(s)`] : []), ...(f.removed ? [`remove ${f.removed} old one(s)`] : []), ...rule].join(', ')}`;
}

/** A command line to show (and copy into a shell): arguments with spaces in plain double quotes. */
const shown = (args: string[]) => ['claude', ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');

/** `claude mcp remove` that treats "not there" as done. */
function removeMcp(deps: InstallDeps, exe: string, scope: InstallScope, cwd: string): void {
  const r = deps.claude.run(exe, mcpRemoveArgs(scope), cwd);
  if (r.status !== 0 && !isMcpNotFound(r.output)) {
    throw new HubError('EXTERNAL_FAILED', `${shown(mcpRemoveArgs(scope))} failed (exit ${r.status}): ${r.output}`);
  }
}

function warnings(io: CliIo, deps: InstallDeps, scope: InstallScope, where: Where, target: string, allow: boolean, node: NodeChoice): void {
  if (node.note) io.out(node.note);
  if (scope === 'local' && where.projectDir !== null) {
    if (!deps.isGitIgnored(where.projectDir, target)) {
      io.out(`warning: ${path.relative(where.projectDir, target)} is not git-ignored; it holds this machine's paths, so add it to .gitignore.`);
    }
    if (where.commonDir !== null && !samePath(where.commonDir, path.join(where.projectDir, '.git'))) {
      io.out('note: this is a linked worktree; a local install covers only it. Run hub install claude in each other worktree too.');
    }
  }
  if (scope === 'project') {
    const paths = [node.command, deps.distDir].filter((p) => path.isAbsolute(p)).join(', ');
    io.out(`warning: --scope project commits absolute paths (${paths}); every machine using this repo needs them at the same place.`);
    if (allow) io.out('warning: the allow rule is committed too: hub tools run without a prompt for everyone who uses this repo. --no-allow leaves it out.');
  }
}

/** Projects a user-scope install doesn't reach, because their own local one still runs there. */
function nameOtherInstalls(io: CliIo, deps: InstallDeps, scope: InstallScope, here: string | null): void {
  const others = scope === 'user' ? otherLocalInstalls(deps, here) : [];
  if (others.length === 0) return;
  io.out(`note: ${others.length} other project(s) have their own local install, so hooks can run twice there. In each of these folders:`);
  for (const folder of others) io.out(`    ${folder}`);
  io.out(`  run: node "${path.join(deps.distDir, 'hub.js')}" uninstall claude --scope local`);
}

function hubFiles(deps: InstallDeps): { hookJs: string; mcpJs: string } {
  const hookJs = path.join(deps.distDir, 'hook.js');
  const mcpJs = path.join(deps.distDir, 'mcp.js');
  if (!deps.exists(hookJs) || !deps.exists(mcpJs)) {
    throw new HubError('NOT_FOUND', `No hook.js and mcp.js beside this hub.js (${deps.distDir}). Run "npm run build" in agent-hub, then run install with node <agent-hub>/dist/hub.js.`);
  }
  return { hookJs, mcpJs };
}

export function runInstall(
  ctx: HubContext,
  io: CliIo,
  deps: InstallDeps,
  opts: { scope: InstallScope; node: NodeCommand | null; dryRun: boolean; doorbell: boolean; allow: boolean },
): number {
  const { scope } = opts;
  const { hookJs, mcpJs } = hubFiles(deps);
  const where = whereAmI(ctx);
  const dirs = { projectDir: where.projectDir, configDir: deps.configDir };
  const target = settingsFile(scope, dirs);
  if (target === null) {
    throw new HubError('NOT_A_GIT_REPO', `--scope ${scope} installs into a repo, and ${ctx.cwd} isn't in one. Run it from the repo, or use --scope user.`);
  }
  const cwd = where.projectDir ?? ctx.cwd;
  const exe = deps.claude.locate();
  const bell = decideDoorbell(deps, exe, cwd, opts.doorbell);
  const node = chooseNode(deps, cwd, opts.node, earlierNode(deps, scope, dirs), CLAUDE_NODE);
  const cmd = { node: node.command, hookJs };
  const addMcp = mcpAddArgs(scope, node.command, mcpJs);
  const targetEdit = planFile(deps, scope, target, adding(cmd, plannedHooks({ doorbell: bell.doorbell }), opts.allow));
  const gone = missingHookFiles(deps, dirs);
  const others = ALL_SCOPES.filter((s) => s !== scope).flatMap((s) => {
    const file = settingsFile(s, dirs);
    return file === null ? [] : [planFile(deps, s, file, removing)];
  });

  io.out(`hub install claude --scope ${scope}${opts.dryRun ? ' (dry run: nothing is changed)' : ''}`);
  io.out(`  node:  ${node.shown}`);
  if (node.earlier) io.out(`         ${node.earlier}`);
  io.out(`  mcp:   ${shown(addMcp)}`);
  io.out(`  hooks: ${summary(targetEdit)}${bell.doorbell ? ' (with the doorbell)' : ' (no doorbell)'}`);
  io.out(
    opts.allow
      ? `  allow: ${ALLOW_RULE} in permissions.allow: every hub tool runs without a prompt (--no-allow leaves it out)`
      : `  allow: no rule (--no-allow)${targetEdit.allow === 'removed' ? '; the earlier one is removed' : ''}`,
  );
  if (bell.note) io.out(bell.note);
  for (const g of gone) io.out(`note: the hooks in ${g.settings} run ${g.missing}, which no longer exists; this install replaces them.`);
  for (const f of others.filter((o) => o.action !== 'none')) io.out(`  move:  ${summary(f)} (was --scope ${f.scope})`);
  if (others.length > 0) io.out(`  also:  ${others.map((o) => shown(mcpRemoveArgs(o.scope))).join('; ')} (if there)`);
  if (opts.dryRun) {
    nameOtherInstalls(io, deps, scope, where.projectDir);
    return 0;
  }

  if (exe === null) {
    io.err('hub install: the claude CLI is not on PATH, so nothing was changed. Install Claude Code, or add the MCP server yourself:');
    io.err(`  ${shown(addMcp)}`);
    io.err('then re-run hub install claude to write the hooks.');
    return 1;
  }

  removeMcp(deps, exe, scope, cwd);
  const added = deps.claude.run(exe, addMcp, cwd);
  if (added.status !== 0) {
    throw new HubError('EXTERNAL_FAILED', `${shown(addMcp)} failed (exit ${added.status}): ${added.output}. Nothing else was changed.`);
  }
  try {
    applyFile(deps, targetEdit);
  } catch (e) {
    io.err(`hub install: writing ${target} failed; removing the MCP server again.`);
    const back = deps.claude.run(exe, mcpRemoveArgs(scope), cwd);
    if (back.status !== 0) io.err(`hub install: ${shown(mcpRemoveArgs(scope))} also failed: ${back.output}. Run it yourself.`);
    throw e;
  }
  for (const f of others) {
    try {
      applyFile(deps, f);
      removeMcp(deps, exe, f.scope, cwd);
    } catch (e) {
      io.err(`warning: couldn't remove the old --scope ${f.scope} install (${e instanceof Error ? e.message : String(e)}); run hub uninstall claude, then install again.`);
    }
  }
  warnings(io, deps, scope, where, target, opts.allow, node);
  nameOtherInstalls(io, deps, scope, where.projectDir);
  io.out('Installed. Restart running Claude Code sessions here to load the hooks and the agent-hub MCP server.');
  return 0;
}

export function runUninstall(ctx: HubContext, io: CliIo, deps: InstallDeps, opts: { scope: InstallScope | null; dryRun: boolean }): number {
  const where = whereAmI(ctx);
  const dirs = { projectDir: where.projectDir, configDir: deps.configDir };
  const scopes = opts.scope === null ? ALL_SCOPES : [opts.scope];
  if (opts.scope !== null && settingsFile(opts.scope, dirs) === null) {
    throw new HubError('NOT_A_GIT_REPO', `--scope ${opts.scope} is installed in a repo, and ${ctx.cwd} isn't in one. Run it from the repo.`);
  }
  const edits = scopes.flatMap((s) => {
    const file = settingsFile(s, dirs);
    return file === null ? [] : [planFile(deps, s, file, removing)];
  });
  const cwd = where.projectDir ?? ctx.cwd;
  io.out(`hub uninstall claude${opts.scope === null ? '' : ` --scope ${opts.scope}`}${opts.dryRun ? ' (dry run: nothing is changed)' : ''}`);
  for (const f of edits) io.out(`  settings: ${summary(f)}`);
  io.out(`  mcp:      ${scopes.map((s) => shown(mcpRemoveArgs(s))).join('; ')} (if there)`);
  if (opts.dryRun) return 0;

  const exe = deps.claude.locate();
  if (exe === null) {
    io.err('hub uninstall: the claude CLI is not on PATH, so nothing was changed. Remove the MCP server yourself:');
    for (const s of scopes) io.err(`  ${shown(mcpRemoveArgs(s))}`);
    io.err('then re-run hub uninstall claude to remove the hooks.');
    return 1;
  }
  for (const f of edits) applyFile(deps, f);
  for (const s of scopes) removeMcp(deps, exe, s, cwd);
  io.out('Uninstalled. Restart running Claude Code sessions here to drop the hooks and the MCP server.');
  return 0;
}
