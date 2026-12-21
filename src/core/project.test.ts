import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { walkGitDirs, type GitDirs } from './gitDirs';
import { nameSlug, projectDisplayName, projectFromDirs, projectOf, sameProject } from './project';
import { ProjectId } from './schemas';
import { testHubContext } from './testContext';

const sandbox = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-project-'));
const repo = path.join(sandbox, 'My-Repo');
const worktree = path.join(sandbox, 'wt');
const bare = path.join(sandbox, 'bare.git');
const outside = path.join(sandbox, 'plain');
const junction = path.join(sandbox, 'link');
const env = { GIT_CEILING_DIRECTORIES: sandbox };
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=hub@test', '-c', 'user.name=hub', ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'pipe',
  });

beforeAll(() => {
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);
  git(sandbox, 'init', '-q', '--bare', bare);
  symlinkSync(repo, junction, 'junction');
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe('projectOf', () => {
  it('a main worktree, a subfolder and a linked worktree are one project', () => {
    const main = projectOf(repo, env);
    expect(main).not.toBeNull();
    expect(projectOf(path.join(repo, 'src'), env)).toBe(main);
    expect(projectOf(worktree, env)).toBe(main);
  });

  it('a junction to the repo is the same project as its real path', () => {
    expect(projectOf(junction, env)).toBe(projectOf(repo, env));
  });

  it.runIf(process.platform === 'win32')('Windows: the id is case-folded, whatever case the cwd has', () => {
    const p = projectOf(repo.toUpperCase(), env);
    expect(p).toBe(projectOf(repo, env));
    expect(p).toBe(p?.toLowerCase());
  });

  it('outside any repo, or in a bare layout the walk can not read: null', () => {
    expect(projectOf(outside, env)).toBeNull();
    expect(projectOf(bare, env)).toBeNull();
    expect(projectOf(repo, { ...env, GIT_DIR: path.join(repo, '.git') })).toBeNull();
  });

  it('a repo whose worktree is the home folder (dotfiles) is no project', () => {
    const walk = walkGitDirs(repo, env);
    if (walk.kind !== 'found') throw new Error('the sandbox repo was not found');
    expect(projectFromDirs(walk.dirs, () => repo)).toBeNull();
    expect(projectFromDirs(walk.dirs, () => outside)).toBe(projectOf(repo, env));
  });
});

describe('sameProject', () => {
  const a = ProjectId.parse('D:\\dev\\a\\.git');
  const b = ProjectId.parse('D:\\dev\\b\\.git');
  it.each([
    [a, a, true],
    [a, b, false],
    [a, null, false],
    [null, a, false],
    [null, null, false],
  ] as const)('%s vs %s → %s', (x, y, same) => {
    expect(sameProject(x, y)).toBe(same);
  });
});

describe('the context port', () => {
  it('project() runs the finder once per context and never spawns git', () => {
    const finder = vi.fn(projectOf);
    const ctx = testHubContext({ findProject: finder });
    ctx.project();
    ctx.project();
    expect(finder).toHaveBeenCalledTimes(1);
  });

  it('a null project is memoised too', () => {
    const finder = vi.fn(() => null);
    const ctx = testHubContext({ findProject: finder });
    expect(ctx.project()).toBeNull();
    expect(ctx.project()).toBeNull();
    expect(finder).toHaveBeenCalledTimes(1);
  });
});

describe('projectDisplayName', () => {
  it('the main worktree folder, with its case on disk', () => {
    const p = projectOf(worktree, env);
    if (!p) throw new Error('no project');
    expect(projectDisplayName(p)).toBe('My-Repo');
  });

  it.each([
    ['D:\\dev\\x\\.git\\modules\\lib', 'lib'],
    ['D:\\srv\\shared.git', 'shared'],
  ])('%s → %s (layouts without a .git folder name)', (dir, name) => {
    expect(projectDisplayName(ProjectId.parse(dir)).toLowerCase()).toBe(name);
  });

  it('works from GitDirs as the walk returns them', () => {
    const dirs: GitDirs = { commonDir: path.join(repo, '.git'), worktree: repo };
    const p = projectFromDirs(dirs, () => outside);
    expect(p && projectDisplayName(p)).toBe('My-Repo');
  });
});

describe('nameSlug', () => {
  it.each([
    ['agent-hub', 20, 'agent-hub'],
    ['@research-and-develop', 40, 'research-and-develop'],
    ['My Repo (old)', 20, 'my-repo-old'],
    ['task-scheduler', 5, 'task'],
    ['Ünïcode', 20, 'n-code'],
    ['***', 20, ''],
    ['abc', 0, ''],
  ])('%j, max %i → %j', (text, max, slug) => {
    expect(nameSlug(text, max)).toBe(slug);
  });
});
