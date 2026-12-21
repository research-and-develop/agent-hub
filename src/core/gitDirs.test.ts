import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HubError } from './errors';
import { gitContext } from './git';
import { locateGitDirs, normalizeFsPath, walkGitDirs } from './gitDirs';
import { testHubContext } from './testContext';

// Count every process the code under test spawns (git.ts's fallback); the
// test's own git calls go through `realExecFileSync` and are not counted.
const counter = vi.hoisted(() => ({ spawns: 0, real: null as null | typeof import('node:child_process').execFileSync }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  counter.real = actual.execFileSync;
  const counted = ((...args: Parameters<typeof actual.execFileSync>) => {
    counter.spawns++;
    return actual.execFileSync(...args);
  }) as typeof actual.execFileSync;
  return { ...actual, execFileSync: counted };
});

const sandbox = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-gitdirs-'));
const repo = path.join(sandbox, 'repo');
const subdir = path.join(repo, 'src', 'deep');
const worktree = path.join(sandbox, 'wt');
const libRepo = path.join(sandbox, 'lib');
const submodule = path.join(repo, 'vendor', 'lib');
const bare = path.join(sandbox, 'bare.git');
const outside = path.join(sandbox, 'not-a-repo');
// Never let discovery climb out of the sandbox into a real repo.
const env = { GIT_CEILING_DIRECTORIES: sandbox };
const gitEnv = { ...process.env, ...env };

const git = (cwd: string, ...args: string[]) =>
  String(
    counter.real!('git', ['-c', 'user.email=hub@test', '-c', 'user.name=hub', '-c', 'protocol.file.allow=always', ...args], {
      cwd,
      env: gitEnv,
      stdio: 'pipe',
      encoding: 'utf8',
    }),
  ).trim();

beforeAll(() => {
  mkdirSync(subdir, { recursive: true });
  mkdirSync(libRepo, { recursive: true });
  mkdirSync(outside, { recursive: true });
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', worktree);
  git(libRepo, 'init', '-q', '-b', 'master');
  git(libRepo, 'commit', '-q', '--allow-empty', '-m', 'lib');
  git(repo, 'submodule', 'add', '-q', libRepo, 'vendor/lib');
  git(sandbox, 'init', '-q', '--bare', bare);
});

afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

beforeEach(() => {
  counter.spawns = 0;
});

/** What git itself says, normalised the same way. */
function fromGit(cwd: string) {
  return {
    commonDir: normalizeFsPath(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')),
    worktree: normalizeFsPath(git(cwd, 'rev-parse', '--show-toplevel')),
  };
}

describe('walkGitDirs agrees with git, without spawning it', () => {
  it.each([
    ['plain repo', () => repo],
    ['subdirectory', () => subdir],
    ['linked worktree', () => worktree],
    ['submodule', () => submodule],
  ])('%s', (_label, cwdOf) => {
    const expected = fromGit(cwdOf());
    counter.spawns = 0;
    expect(locateGitDirs(cwdOf(), env)).toEqual(expected);
    expect(counter.spawns).toBe(0);
  });

  it('worktrees share the common dir but not the worktree root', () => {
    const main = locateGitDirs(repo, env);
    const linked = locateGitDirs(worktree, env);
    expect(linked.commonDir).toBe(main.commonDir);
    expect(linked.worktree).not.toBe(main.worktree);
  });

  it('reads a relative, CRLF-terminated gitdir line (Windows checkouts)', () => {
    const fake = path.join(sandbox, 'crlf');
    mkdirSync(fake, { recursive: true });
    const rel = path.relative(fake, path.join(repo, '.git', 'worktrees', 'wt'));
    writeFileSync(path.join(fake, '.git'), `gitdir: ${rel}\r\n`);
    expect(walkGitDirs(fake, env)).toEqual({
      kind: 'found',
      dirs: { commonDir: fromGit(repo).commonDir, worktree: normalizeFsPath(fake) },
    });
  });
});

describe('the fallback and the edges', () => {
  it('outside any repo: NOT_A_GIT_REPO, and git is not spawned', () => {
    expect(walkGitDirs(outside, env)).toEqual({ kind: 'none' });
    expect(() => locateGitDirs(outside, env)).toThrow(expect.objectContaining({ code: 'NOT_A_GIT_REPO' }) as HubError);
    expect(counter.spawns).toBe(0);
  });

  it('stops at GIT_CEILING_DIRECTORIES like git does', () => {
    expect(walkGitDirs(subdir, { GIT_CEILING_DIRECTORIES: path.join(repo, 'src') })).toEqual({ kind: 'none' });
  });

  it.each([
    ['GIT_DIR set', () => walkGitDirs(repo, { ...env, GIT_DIR: path.join(repo, '.git') }), /GIT_DIR/],
    ['a bare repository', () => walkGitDirs(bare, env), /bare/],
    ['cwd inside the git dir (it looks bare)', () => walkGitDirs(path.join(repo, '.git', 'refs'), env), /bare/],
  ])('%s → unrecognised, so git decides', (_label, walk, why) => {
    const result = walk();
    expect(result.kind).toBe('unrecognised');
    expect(result.kind === 'unrecognised' && result.why).toMatch(why);
  });

  it('a bare repository resolves through git, with no worktree', () => {
    expect(locateGitDirs(bare, env)).toEqual({ commonDir: normalizeFsPath(bare), worktree: null });
    expect(counter.spawns).toBeGreaterThan(0);
  });

  it('a .git file without a gitdir line falls back to git', () => {
    const broken = path.join(outside, 'broken');
    mkdirSync(broken, { recursive: true });
    writeFileSync(path.join(broken, '.git'), 'not a gitfile\n');
    expect(walkGitDirs(broken, env).kind).toBe('unrecognised');
    expect(() => locateGitDirs(broken, env)).toThrow(expect.objectContaining({ code: 'NOT_A_GIT_REPO' }) as HubError);
  });
});

describe('normalizeFsPath', () => {
  it('a stored agents.worktree (path.normalize of git output) matches the walk', () => {
    const stored = gitContext(worktree).worktree;
    expect(normalizeFsPath(stored)).toBe(locateGitDirs(worktree, env).worktree);
  });

  it.runIf(process.platform === 'win32')('upper-cases the drive letter and drops a trailing separator', () => {
    const p = normalizeFsPath(repo.replace(/^[A-Z]:/, (d) => d.toLowerCase()) + '\\');
    expect(p).toBe(normalizeFsPath(repo));
    expect(p).toMatch(/^[A-Z]:\\/);
    expect(p.endsWith('\\')).toBe(false);
  });

  it('leaves a missing path resolved and normalised', () => {
    const missing = path.join(sandbox, 'nope', '..', 'nope2', 'x');
    expect(normalizeFsPath(missing)).toBe(normalizeFsPath(path.join(sandbox, 'nope2', 'x')));
  });
});

describe('the context port', () => {
  it('gitDirs looks up once; the location never asks git dirs (the file is machine-wide)', () => {
    const finder = vi.fn(locateGitDirs);
    const ctx = testHubContext({ env: { AGENT_HUB_DB: '', ...env }, findGitDirs: finder });
    expect(ctx.location().source).toBe('machine');
    expect(finder).not.toHaveBeenCalled();
    expect(ctx.gitDirs().worktree).toBe(locateGitDirs(process.cwd(), {}).worktree);
    ctx.gitDirs();
    expect(finder).toHaveBeenCalledTimes(1);
  });
});
