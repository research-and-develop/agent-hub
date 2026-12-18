import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HubError } from './errors';
import { gitContext } from './git';
import { HUB_DB_FILENAME, resolveHubLocation } from './location';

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
  it('defaults to <git common dir>/agent-hub.db, from any subdirectory', () => {
    const loc = resolveHubLocation({ cwd: path.join(repo, 'src', 'deep'), env: ceiling });
    expect(loc.source).toBe('git');
    expect(path.basename(loc.path)).toBe(HUB_DB_FILENAME);
    expect(real(path.dirname(loc.path))).toBe(real(path.join(repo, '.git')));
  });

  it('every worktree of a repo shares ONE hub', () => {
    const fromRepo = resolveHubLocation({ cwd: repo, env: ceiling });
    const fromWorktree = resolveHubLocation({ cwd: worktree, env: ceiling });
    expect(real(path.dirname(fromWorktree.path))).toBe(real(path.dirname(fromRepo.path)));
  });

  it('AGENT_HUB_DB overrides, resolved against cwd; ":memory:" passes through', () => {
    expect(resolveHubLocation({ cwd: repo, env: { AGENT_HUB_DB: 'x/hub.db' } })).toEqual({ path: path.resolve(repo, 'x/hub.db'), source: 'env' });
    expect(resolveHubLocation({ cwd: repo, env: { AGENT_HUB_DB: ':memory:' } }).path).toBe(':memory:');
  });

  it('outside a repo it fails with NOT_A_GIT_REPO and says how to fix it', () => {
    const outside = path.join(sandbox, 'not-a-repo');
    mkdirSync(outside, { recursive: true });
    try {
      resolveHubLocation({ cwd: outside, env: ceiling });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HubError);
      expect((e as HubError).code).toBe('NOT_A_GIT_REPO');
      expect((e as HubError).message).toContain('AGENT_HUB_DB');
    }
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
