import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { gitContext } from './git';
import { HUB_DB_FILENAME, hubPathWarning, resolveHubLocation } from './location';
import { testHubContext } from './testContext';

const sandbox = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-git-'));
const repo = path.join(sandbox, 'repo');
const worktree = path.join(sandbox, 'wt');
// Never let discovery climb out of the sandbox into a real repo.
const env = { ...process.env, GIT_CEILING_DIRECTORIES: sandbox };
const ceiling = { GIT_CEILING_DIRECTORIES: sandbox };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=hub@test', '-c', 'user.name=hub', ...args], { cwd, env, stdio: 'pipe', encoding: 'utf8' }).trim();
const real = (p: string) => realpathSync.native(p).toLowerCase();

beforeAll(() => {
  process.env.GIT_CEILING_DIRECTORIES = sandbox;
  mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);
});

afterAll(() => {
  delete process.env.GIT_CEILING_DIRECTORIES;
  rmSync(sandbox, { recursive: true, force: true });
});

describe('resolveHubLocation', () => {
  const home = () => 'C:\\Users\\dev';
  it.each([
    ['win32, LOCALAPPDATA set', 'win32', { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'C:\\Users\\dev\\AppData\\Local\\agent-hub\\hub.db'],
    ['win32, LOCALAPPDATA unset → <home>\\AppData\\Local', 'win32', {}, 'C:\\Users\\dev\\AppData\\Local\\agent-hub\\hub.db'],
    ['win32, LOCALAPPDATA blank → the fallback', 'win32', { LOCALAPPDATA: '  ' }, 'C:\\Users\\dev\\AppData\\Local\\agent-hub\\hub.db'],
    ['linux', 'linux', { LOCALAPPDATA: 'ignored' }, '/home/dev/.agent-hub/hub.db'],
    ['darwin', 'darwin', {}, '/home/dev/.agent-hub/hub.db'],
  ] as const)('%s', (_name, platform, env, expected) => {
    const homedir = platform === 'win32' ? home : () => '/home/dev';
    expect(resolveHubLocation({ cwd: repo, env, platform, homedir })).toEqual({ path: expected, source: 'machine' });
    expect(path.basename(expected)).toBe(HUB_DB_FILENAME);
  });

  it('is the same file from any repo, worktree or folder', () => {
    const paths = [repo, worktree, sandbox].map((cwd) => resolveHubLocation({ cwd, env: ceiling }).path);
    expect(new Set(paths).size).toBe(1);
  });

  it('AGENT_HUB_DB overrides, resolved against cwd; ":memory:" passes through', () => {
    expect(resolveHubLocation({ cwd: repo, env: { AGENT_HUB_DB: 'x/hub.db' } })).toEqual({ path: path.resolve(repo, 'x/hub.db'), source: 'env' });
    expect(resolveHubLocation({ cwd: repo, env: { AGENT_HUB_DB: ':memory:' } }).path).toBe(':memory:');
  });
});

describe('hubPathWarning', () => {
  it.each([
    ['\\\\server\\share\\hub.db', 'network share'],
    ['//server/share/hub.db', 'network share'],
    ['\\\\?\\UNC\\server\\share\\hub.db', 'network share'],
    ['C:\\Users\\dev\\OneDrive\\hub.db', 'OneDrive'],
    ['C:\\Users\\dev\\OneDrive - Contoso\\x\\hub.db', 'OneDrive'],
  ])('%s → a warning (%s)', (file, words) => {
    expect(hubPathWarning(file)).toContain(words);
    expect(hubPathWarning(file)).toContain('AGENT_HUB_DB');
  });

  it.each(['C:\\Users\\dev\\AppData\\Local\\agent-hub\\hub.db', '\\\\?\\C:\\long\\hub.db', '/home/dev/.agent-hub/hub.db', ':memory:', 'C:\\OneDriveTools\\hub.db'])(
    '%s → none',
    (file) => {
      expect(hubPathWarning(file)).toBeNull();
    },
  );

  it('a context logs it once, when it resolves the location', () => {
    const ctx = testHubContext({ env: { AGENT_HUB_DB: '\\\\server\\share\\hub.db' } });
    ctx.location();
    ctx.location();
    expect(ctx.logs.filter((l) => l.includes('network share'))).toHaveLength(1);
  });
});

describe('gitContext', () => {
  it('reports branch and a full HEAD sha, parsed through the schemas', () => {
    const ctx = gitContext(worktree);
    expect(ctx.branch).toBe('side');
    expect(ctx.head).toMatch(/^[0-9a-f]{40}$/);
    expect(real(ctx.worktree)).toBe(real(worktree));
  });

  it('a detached HEAD has no branch', () => {
    const head = git(repo, 'rev-parse', 'HEAD');
    const detached = path.join(sandbox, 'detached');
    git(repo, 'worktree', 'add', '-q', '--detach', detached, head);
    expect(gitContext(detached)).toMatchObject({ branch: null, head });
  });
});
