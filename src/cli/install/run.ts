/**
 * `hub install claude` / `hub uninstall claude`, end to end.
 *
 * Install, in this order, so a failure leaves the old install working:
 *   1. read and parse every settings file involved; any we can't edit
 *      safely → refuse, nothing changed;
 *   2. print the plan (`--dry-run` stops here);
 *   3. no `claude` on PATH → print the commands to run, stop, nothing written;
 *   4. MCP server into the target scope (`claude mcp remove`, then `add`);
 *   5. hooks into the target scope's settings file; if that fails the MCP
 *      entry is removed again;
 *   6. ours removed from the other scopes (a scope move), best-effort.
 * Uninstall removes ours from every scope: settings files first, then MCP.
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
  type SettingsEdit,
} from '../../adapters/claude/install';
import type { HubContext } from '../../core/context';
import { HubError, isHubError } from '../../core/errors';
import { InstallScope } from '../../core/schemas';
import type { CliIo } from '../io';
import type { InstallDeps } from './deps';
import { decideDoorbell } from './doorbellGate';
import type { FileSnapshot } from './settingsFile';

const ALL_SCOPES = InstallScope.options;

interface FileEdit {
  scope: InstallScope;
  file: string;
  seen: FileSnapshot;
  next: SettingsEdit['settings'];
  added: number;
  removed: number;
  action: 'write' | 'remove' | 'none';
}

interface Where {
  projectDir: string | null;
  commonDir: string | null;
}

/** This checkout's worktree and common git dir; nulls outside a repo (user scope still works). */
function whereAmI(ctx: HubContext): Where {
  try {
    const dirs = ctx.gitDirs();
    return { projectDir: dirs.worktree, commonDir: dirs.commonDir };
  } catch (e) {
    if (isHubError(e) && e.code === 'NOT_A_GIT_REPO') return { projectDir: null, commonDir: null };
    throw e;
  }
}

function planFile(deps: InstallDeps, scope: InstallScope, file: string, edit: (s: SettingsEdit['settings']) => SettingsEdit): FileEdit {
  const seen = deps.fs.read(file);
  const before = parseSettings(seen.text, file);
  const { settings: next, added, removed } = edit(before);
  const action = sameSettings(before, next) ? 'none' : removed > 0 && added === 0 && isEmptySettings(next) ? 'remove' : 'write';
  return { scope, file, seen, next, added, removed, action };
}

function applyFile(deps: InstallDeps, f: FileEdit): void {
  if (f.action === 'write') deps.fs.write(f.file, settingsText(f.next), f.seen);
  else if (f.action === 'remove') deps.fs.remove(f.file, f.seen);
}

const summary = (f: FileEdit) =>
  f.action === 'none'
    ? `${f.file}: unchanged`
    : f.action === 'remove'
      ? `${f.file}: remove ${f.removed} hook(s) of ours; the file is then empty and is deleted (kept as .bak)`
      : `${f.file}: ${f.added ? `add ${f.added} hook(s)` : ''}${f.added && f.removed ? ', ' : ''}${f.removed ? `remove ${f.removed} old one(s)` : ''}`;

/** A command line to show (and copy into a shell): arguments with spaces in plain double quotes. */
const shown = (args: string[]) => ['claude', ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');

/** `claude mcp remove` that treats "not there" as done. */
function removeMcp(deps: InstallDeps, exe: string, scope: InstallScope, cwd: string): void {
  const r = deps.claude.run(exe, mcpRemoveArgs(scope), cwd);
  if (r.status !== 0 && !isMcpNotFound(r.output)) {
    throw new HubError('EXTERNAL_FAILED', `${shown(mcpRemoveArgs(scope))} failed (exit ${r.status}): ${r.output}`);
  }
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

const VERSIONED_NODE = /[\\/](volta|\.?nvm|nvm4w|fnm|nodenv|\.asdf|scoop[\\/]apps[\\/]nodejs[\\/]\d)/i;

function warnings(io: CliIo, deps: InstallDeps, scope: InstallScope, where: Where, target: string): void {
  if (VERSIONED_NODE.test(deps.node)) {
    io.out(`note: ${deps.node} belongs to one installed Node version; after removing that version, re-run hub install claude.`);
  }
  if (scope === 'local' && where.projectDir !== null) {
    if (!deps.isGitIgnored(where.projectDir, target)) {
      io.out(`warning: ${path.relative(where.projectDir, target)} is not git-ignored; it holds this machine's paths, so add it to .gitignore.`);
    }
    if (where.commonDir !== null && !samePath(where.commonDir, path.join(where.projectDir, '.git'))) {
      io.out('note: this is a linked worktree; a local install covers only it. Run hub install claude in each other worktree too.');
    }
  }
  if (scope === 'project') {
    io.out(`warning: --scope project commits absolute paths (${deps.node}, ${deps.distDir}); every machine using this repo needs them at the same place.`);
  }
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
  opts: { scope: InstallScope; dryRun: boolean; doorbell: boolean },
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
  const cmd = { node: deps.node, hookJs };
  const targetEdit = planFile(deps, scope, target, (s) => withOurHooks(s, cmd, plannedHooks({ doorbell: bell.doorbell })));
  const others = ALL_SCOPES.filter((s) => s !== scope).flatMap((s) => {
    const file = settingsFile(s, dirs);
    return file === null ? [] : [planFile(deps, s, file, withoutOurHooks)];
  });

  io.out(`hub install claude --scope ${scope}${opts.dryRun ? ' (dry run: nothing is changed)' : ''}`);
  io.out(`  node:  ${deps.node}`);
  io.out(`  mcp:   ${shown(mcpAddArgs(scope, deps.node, mcpJs))}`);
  io.out(`  hooks: ${summary(targetEdit)}${bell.doorbell ? ' (with the doorbell)' : ' (no doorbell)'}`);
  if (bell.note) io.out(bell.note);
  for (const f of others.filter((o) => o.action !== 'none')) io.out(`  move:  ${summary(f)} (was --scope ${f.scope})`);
  if (others.length > 0) io.out(`  also:  ${others.map((o) => shown(mcpRemoveArgs(o.scope))).join('; ')} (if there)`);
  if (opts.dryRun) return 0;

  if (exe === null) {
    io.err('hub install: the claude CLI is not on PATH, so nothing was changed. Install Claude Code, or add the MCP server yourself:');
    io.err(`  ${shown(mcpAddArgs(scope, deps.node, mcpJs))}`);
    io.err('then re-run hub install claude to write the hooks.');
    return 1;
  }

  removeMcp(deps, exe, scope, cwd);
  const added = deps.claude.run(exe, mcpAddArgs(scope, deps.node, mcpJs), cwd);
  if (added.status !== 0) {
    throw new HubError('EXTERNAL_FAILED', `${shown(mcpAddArgs(scope, deps.node, mcpJs))} failed (exit ${added.status}): ${added.output}. Nothing else was changed.`);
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
  warnings(io, deps, scope, where, target);
  io.out('Installed. Restart running Claude Code sessions here to load the hooks and the agent-hub MCP server.');
  return 0;
}

export function runUninstall(ctx: HubContext, io: CliIo, deps: InstallDeps, opts: { dryRun: boolean }): number {
  const where = whereAmI(ctx);
  const dirs = { projectDir: where.projectDir, configDir: deps.configDir };
  const edits = ALL_SCOPES.flatMap((s) => {
    const file = settingsFile(s, dirs);
    return file === null ? [] : [planFile(deps, s, file, withoutOurHooks)];
  });
  const cwd = where.projectDir ?? ctx.cwd;
  io.out(`hub uninstall claude${opts.dryRun ? ' (dry run: nothing is changed)' : ''}`);
  for (const f of edits) io.out(`  hooks: ${summary(f)}`);
  io.out(`  mcp:   ${ALL_SCOPES.map((s) => shown(mcpRemoveArgs(s))).join('; ')} (if there)`);
  if (opts.dryRun) return 0;

  const exe = deps.claude.locate();
  if (exe === null) {
    io.err('hub uninstall: the claude CLI is not on PATH, so nothing was changed. Remove the MCP server yourself:');
    for (const s of ALL_SCOPES) io.err(`  ${shown(mcpRemoveArgs(s))}`);
    io.err('then re-run hub uninstall claude to remove the hooks.');
    return 1;
  }
  for (const f of edits) applyFile(deps, f);
  for (const s of ALL_SCOPES) removeMcp(deps, exe, s, cwd);
  io.out('Uninstalled. Restart running Claude Code sessions here to drop the hooks and the MCP server.');
  return 0;
}
