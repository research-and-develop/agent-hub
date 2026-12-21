import path from 'node:path';
import { parseArgs } from 'node:util';

import { describe, expect, it } from 'vitest';

import { HubError, isHubError } from '../../core/errors';
import { testHubContext } from '../../core/testContext';
import type { CliCommand } from '../command';
import { makeInstall, makeUninstall } from '../commands/install';
import { bufferIo } from '../io';
import type { RunResult } from './claudeCli';
import type { InstallDeps } from './deps';
import { claudeVersionOf } from './doorbellGate';
import type { SettingsFs } from './settingsFile';

const REPO = path.join('D:', 'repo');
const CONFIG = path.join('C:', 'Users', 'me', '.claude');
const LOCAL = path.join(REPO, '.claude', 'settings.local.json');
const PROJECT = path.join(REPO, '.claude', 'settings.json');
const USER = path.join(CONFIG, 'settings.json');
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const DIST = path.join('D:', 'tools', 'agent-hub', 'dist');

function fakeDeps(
  opts: { claude?: boolean; respond?: (args: string[]) => RunResult; failWrite?: boolean; node?: string; ignored?: boolean; version?: RunResult } = {},
) {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  let tick = 1;
  const calls: string[][] = [];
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
    exists: (f) => f.startsWith(DIST),
    node: opts.node ?? NODE,
    distDir: DIST,
    configDir: CONFIG,
  };
  const seed = (f: string, value: unknown) => files.set(f, { text: typeof value === 'string' ? value : JSON.stringify(value), mtimeMs: tick++ });
  const json = (f: string) => {
    const e = files.get(f);
    return e ? JSON.parse(e.text) : undefined;
  };
  return { deps, files, calls, seed, json };
}

const inRepo = (commonDir = path.join(REPO, '.git')) => testHubContext({ findGitDirs: () => ({ commonDir, worktree: REPO }) });
const outsideRepo = () =>
  testHubContext({
    findGitDirs: () => {
      throw new HubError('NOT_A_GIT_REPO', 'no repo');
    },
  });

async function run(command: CliCommand, argv: string[], ctx = inRepo()) {
  const io = bufferIo();
  const code = await command.run(parseArgs({ args: argv, options: command.options, allowPositionals: true, strict: true }), ctx, io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}
const install = (f: ReturnType<typeof fakeDeps>, ...argv: string[]) => run(makeInstall(() => f.deps), ['claude', ...argv]);
const uninstall = (f: ReturnType<typeof fakeDeps>, ...argv: string[]) => run(makeUninstall(() => f.deps), ['claude', ...argv]);
const mcp = (verb: string, scope: string) => (verb === 'add' ? ['mcp', 'add', '--scope', scope, 'agent-hub', '--', NODE, path.join(DIST, 'mcp.js')] : ['mcp', 'remove', '--scope', scope, 'agent-hub']);
const hookCount = (settings: { hooks?: Record<string, unknown[]> } | undefined) => JSON.stringify(settings ?? {}).split('hook.js').length - 1;

async function expectHubError(p: Promise<unknown>, code: string, text?: string) {
  try {
    await p;
    expect.unreachable();
  } catch (e) {
    expect(isHubError(e) && e.code).toBe(code);
    if (text) expect(String(e)).toContain(text);
  }
}

describe('hub install claude', () => {
  it('default scope local: MCP removed then added there, hooks written, the other scopes cleaned', async () => {
    const f = fakeDeps();
    const r = await install(f);
    expect(r.code).toBe(0);
    expect(f.calls).toEqual([mcp('remove', 'local'), mcp('add', 'local'), mcp('remove', 'project'), mcp('remove', 'user')]);
    expect(hookCount(f.json(LOCAL))).toBe(6);
    expect(f.files.has(PROJECT) || f.files.has(USER)).toBe(false);
    expect(r.out).toContain('Installed.');
  });

  it('re-install: the settings file is not rewritten', async () => {
    const f = fakeDeps();
    await install(f);
    const before = f.files.get(LOCAL);
    await install(f);
    expect(f.files.get(LOCAL)).toBe(before);
    expect(hookCount(f.json(LOCAL))).toBe(6);
  });

  it('scope move: ours leave the old scope (a file left empty is deleted), theirs stay', async () => {
    const f = fakeDeps();
    await install(f, '--scope', 'project');
    f.seed(USER, { model: 'opus' });
    await install(f, '--scope', 'user');
    expect(f.files.has(PROJECT)).toBe(false);
    expect(hookCount(f.json(USER))).toBe(6);
    expect(f.json(USER).model).toBe('opus');
    expect(f.calls.slice(-4)).toEqual([mcp('remove', 'user'), mcp('add', 'user'), mcp('remove', 'local'), mcp('remove', 'project')]);
  });

  it.each([
    ['--no-doorbell', { argv: ['--no-doorbell'] }, null],
    ['Claude Code older than 2.1.353', { version: { status: 0, output: '2.1.352 (Claude Code)' } }, /Claude Code 2\.1\.352 is older than 2\.1\.353/],
    ['an unreadable version', { version: { status: 1, output: 'boom' } }, /couldn't read the Claude Code version \(boom\)/],
  ] as const)('the doorbell is left out: %s', async (_name, over, note) => {
    const f = fakeDeps('version' in over ? { version: over.version } : {});
    const r = await install(f, ...('argv' in over ? over.argv : []));
    expect(r.code).toBe(0);
    expect(hookCount(f.json(LOCAL))).toBe(5);
    expect(JSON.stringify(f.json(LOCAL))).not.toContain('doorbell');
    expect(r.out).toContain('add 5 hook(s) (no doorbell)');
    if (note) expect(r.out).toMatch(note);
    else expect(r.out).not.toContain('note: the doorbell');
  });

  it('a dry run without the claude CLI says the doorbell would be left out', async () => {
    const r = await install(fakeDeps({ claude: false }), '--dry-run');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/the doorbell \(waking idle agents\) is left out: without the claude CLI/);
  });

  it('claude --version output is read wherever the version sits', () => {
    expect(claudeVersionOf('2.1.353 (Claude Code)')).toBe('2.1.353');
    expect(claudeVersionOf('Claude Code v2.2.0-beta.1\n')).toBe('2.2.0-beta.1');
    expect(claudeVersionOf('unknown')).toBeNull();
  });

  it('--dry-run prints the plan and changes nothing', async () => {
    const f = fakeDeps();
    const r = await install(f, '--dry-run', '--scope', 'project');
    expect(r.code).toBe(0);
    expect(f.calls).toEqual([]);
    expect(f.files.size).toBe(0);
    expect(r.out).toContain('dry run: nothing is changed');
    expect(r.out).toContain(`claude mcp add --scope project agent-hub -- "${NODE}"`);
    expect(r.out).toContain(`${PROJECT}: add 6 hook(s) (with the doorbell)`);
  });

  it('no claude on PATH: prints the command, writes nothing, exit 1', async () => {
    const f = fakeDeps({ claude: false });
    const r = await install(f);
    expect(r.code).toBe(1);
    expect(f.files.size).toBe(0);
    expect(r.err).toContain('nothing was changed');
    expect(r.err).toContain('claude mcp add --scope local agent-hub --');
  });

  it('claude mcp add fails: no settings written', async () => {
    const f = fakeDeps({ respond: (a) => (a[1] === 'add' ? { status: 1, output: 'boom' } : { status: 0, output: '' }) });
    await expectHubError(install(f), 'EXTERNAL_FAILED', 'boom');
    expect(f.files.size).toBe(0);
  });

  it('writing the hooks fails: the MCP server is removed again', async () => {
    const f = fakeDeps({ failWrite: true });
    await expect(install(f)).rejects.toThrow('disk full');
    expect(f.calls).toEqual([mcp('remove', 'local'), mcp('add', 'local'), mcp('remove', 'local')]);
  });

  it('an unparseable settings file in any scope: refused before anything runs', async () => {
    const f = fakeDeps();
    f.seed(USER, '{"model": "opus",}');
    await expectHubError(install(f), 'INVALID_INPUT', USER);
    expect(f.calls).toEqual([]);
    expect(f.files.has(LOCAL)).toBe(false);
  });

  it('a foreign claude mcp remove failure is an error, not "not there"', async () => {
    const f = fakeDeps({ respond: (a) => (a[1] === 'remove' ? { status: 1, output: 'EACCES ~/.claude.json' } : { status: 0, output: '' }) });
    await expectHubError(install(f), 'EXTERNAL_FAILED', 'EACCES');
    expect(f.files.size).toBe(0);
  });

  it('outside a repo: user scope works and touches no project scope; local is refused', async () => {
    const f = fakeDeps();
    expect((await run(makeInstall(() => f.deps), ['claude', '--scope', 'user'], outsideRepo())).code).toBe(0);
    expect(f.calls).toEqual([mcp('remove', 'user'), mcp('add', 'user')]);
    expect(hookCount(f.json(USER))).toBe(6);
    await expectHubError(run(makeInstall(() => f.deps), ['claude'], outsideRepo()), 'NOT_A_GIT_REPO', '--scope user');
  });

  it('no built hook.js/mcp.js beside hub.js: refused', async () => {
    const f = fakeDeps();
    f.deps.exists = () => false;
    await expectHubError(install(f), 'NOT_FOUND', 'npm run build');
  });

  it.each([
    [['--scope', 'global'], 'INVALID_INPUT', '"local" (this checkout, the default)'],
    [[], 'INVALID_INPUT', 'usage: hub install claude'],
  ])('argv %j → %s', async (argv, code, text) => {
    const f = fakeDeps();
    await expectHubError(run(makeInstall(() => f.deps), argv[0] === '--scope' ? ['claude', ...argv] : argv), code, text);
  });

  it.each([['codex'], ['claude', 'extra']])('unsupported agent or extra words %j → usage', async (...argv) => {
    await expectHubError(run(makeInstall(() => fakeDeps().deps), argv), 'INVALID_INPUT', 'supported agents: claude');
  });
});

describe('install warnings', () => {
  it('local: not git-ignored → warning; ignored → none', async () => {
    expect((await install(fakeDeps({ ignored: false }))).out).toContain('.claude');
    expect((await install(fakeDeps({ ignored: false }))).out).toMatch(/warning: \.claude[\\/]settings\.local\.json is not git-ignored/);
    expect((await install(fakeDeps({ ignored: true }))).out).not.toContain('git-ignored');
  });

  it('local in a linked worktree → note that other worktrees need their own install', async () => {
    const f = fakeDeps();
    const r = await run(makeInstall(() => f.deps), ['claude'], inRepo(path.join('D:', 'main-repo', '.git')));
    expect(r.out).toContain('linked worktree');
    expect((await install(fakeDeps())).out).not.toContain('linked worktree');
  });

  it('a node from a version manager → re-run after removing that version', async () => {
    const volta = 'C:\\Users\\me\\AppData\\Local\\Volta\\tools\\image\\node\\24.18.0\\node.exe';
    expect((await install(fakeDeps({ node: volta }))).out).toContain('re-run hub install claude');
    expect((await install(fakeDeps())).out).not.toContain('re-run hub install claude');
  });

  it('project scope → absolute paths are committed', async () => {
    expect((await install(fakeDeps(), '--scope', 'project')).out).toContain('commits absolute paths');
  });
});

describe('hub uninstall claude', () => {
  it('removes ours from every scope and every MCP scope; foreign content stays', async () => {
    const f = fakeDeps();
    await install(f);
    f.seed(USER, { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node D:/x/dist/hook.js claude stop' }, { type: 'command', command: 'say bye' }] }] } });
    f.calls.length = 0;
    const r = await uninstall(f);
    expect(r.code).toBe(0);
    expect(f.files.has(LOCAL)).toBe(false);
    expect(f.json(USER)).toEqual({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say bye' }] }] } });
    expect(f.calls).toEqual([mcp('remove', 'local'), mcp('remove', 'project'), mcp('remove', 'user')]);
  });

  it('--dry-run and no-claude change nothing', async () => {
    const f = fakeDeps();
    await install(f);
    const before = f.files.get(LOCAL);
    f.calls.length = 0;
    expect((await uninstall(f, '--dry-run')).code).toBe(0);
    expect(f.calls).toEqual([]);
    const g = fakeDeps({ claude: false });
    g.files.set(LOCAL, before ?? { text: '', mtimeMs: 0 });
    expect((await uninstall(g)).code).toBe(1);
    expect(g.files.get(LOCAL)).toBe(before);
  });
});
