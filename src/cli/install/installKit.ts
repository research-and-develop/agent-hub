/**
 * Test kit for `hub install` / `hub uninstall` (imported by tests only): fake
 * settings files and `claude` CLI, and the two commands run on them.
 */
import path from 'node:path';
import { parseArgs } from 'node:util';

import { HubError } from '../../core/errors';
import { NodeCommand, NodeVersion, type ServerBuild } from '../../core/schemas';
import { testHubContext } from '../../core/testContext';
import type { CliCommand } from '../command';
import { makeInstall, makeUninstall } from '../commands/install';
import { bufferIo } from '../io';
import type { NodeAnswer } from './askNode';
import type { RunResult } from './claudeCli';
import type { CodexPort } from './codex/port';
import type { InstallDeps } from './deps';
import type { SettingsFs } from './settingsFile';

export const REPO = path.join('D:', 'repo');
export const CONFIG = path.join('C:', 'Users', 'me', '.claude');
export const LOCAL = path.join(REPO, '.claude', 'settings.local.json');
export const PROJECT = path.join(REPO, '.claude', 'settings.json');
export const USER = path.join(CONFIG, 'settings.json');
export const NODE = 'C:\\Program Files\\nodejs\\node.exe';
export const DIST = path.join('D:', 'tools', 'agent-hub', 'dist');
export const CODEX_HOME = path.join('C:', 'Users', 'me', '.codex');
export const STATE = path.join('C:', 'Users', 'me', '.claude.json');

export function fakeDeps(
  opts: { claude?: boolean; respond?: (args: string[]) => RunResult; failWrite?: boolean; node?: string; answer?: NodeAnswer | ((command: string) => NodeAnswer); ignored?: boolean; version?: RunResult; gone?: string[]; build?: ServerBuild; codex?: CodexPort } = {},
) {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  let tick = 1;
  const calls: string[][] = [];
  const asked: string[] = [];
  const fs: SettingsFs = {
    read: (f) => files.get(f) ?? { text: null, mtimeMs: null },
    write(f, text, seen) {
      if (opts.failWrite) throw new Error('disk full');
      if ((files.get(f)?.mtimeMs ?? null) !== seen.mtimeMs) throw new HubError('CONFLICT', `${f} changed`);
      files.set(f, { text, mtimeMs: tick++ });
    },
    remove: (f) => void files.delete(f),
  };
  const deps: InstallDeps = {
    fs,
    claude: {
      locate: () => (opts.claude === false ? null : 'C:\\bin\\claude.exe'),
      run: (_exe, args) => {
        if (args[0] === '--version') return opts.version ?? { status: 0, output: '2.1.353 (Claude Code)' };
        calls.push(args);
        return opts.respond?.(args) ?? (args[1] === 'remove' ? { status: 1, output: `No MCP server named "agent-hub" in ${args[3]} scope` } : { status: 0, output: 'Added' });
      },
    },
    isGitIgnored: () => opts.ignored ?? true,
    exists: (f) => !(opts.gone ?? []).includes(f),
    node: NodeCommand.parse(opts.node ?? NODE),
    askNode: (command) => {
      asked.push(command);
      return (typeof opts.answer === 'function' ? opts.answer(command) : opts.answer) ?? { kind: 'node', version: NodeVersion.parse('24.18.0'), real: command === 'node' ? NODE : command };
    },
    distDir: DIST,
    installedBuild: () => opts.build ?? null,
    configDir: CONFIG,
    stateFile: STATE,
    codex: opts.codex ?? { locate: () => null, run: async () => ({ kind: 'timeout' }), open: () => Promise.reject(new Error('no codex here')) },
    codexHome: CODEX_HOME,
  };
  const seed = (f: string, value: unknown) => files.set(f, { text: typeof value === 'string' ? value : JSON.stringify(value), mtimeMs: tick++ });
  const json = (f: string) => {
    const e = files.get(f);
    return e ? JSON.parse(e.text) : undefined;
  };
  return { deps, files, calls, asked, seed, json };
}

export const inRepo = (commonDir = path.join(REPO, '.git')) => testHubContext({ findGitDirs: () => ({ commonDir, worktree: REPO }) });
export const outsideRepo = () =>
  testHubContext({
    findGitDirs: () => {
      throw new HubError('NOT_A_GIT_REPO', 'no repo');
    },
  });

export async function run(command: CliCommand, argv: string[], ctx = inRepo()) {
  const io = bufferIo();
  const code = await command.run(parseArgs({ args: argv, options: command.options, allowPositionals: true, strict: true }), ctx, io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}
export const install = (f: ReturnType<typeof fakeDeps>, ...argv: string[]) => run(makeInstall(() => f.deps), ['claude', ...argv]);
export const uninstall = (f: ReturnType<typeof fakeDeps>, ...argv: string[]) => run(makeUninstall(() => f.deps), ['claude', ...argv]);
export const mcp = (verb: string, scope: string, node = NODE) => (verb === 'add' ? ['mcp', 'add', '--scope', scope, 'agent-hub', '--', node, path.join(DIST, 'mcp.js')] : ['mcp', 'remove', '--scope', scope, 'agent-hub']);
export const hookCount = (settings: { hooks?: Record<string, unknown[]> } | undefined) => JSON.stringify(settings ?? {}).split('hook.js').length - 1;
