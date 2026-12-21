/**
 * Everything the hub asks git. Plain `git` subprocesses (no libgit2 — native
 * modules break on Windows), and every answer is parsed through a schema:
 * git output is a boundary like any other.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { HubError } from './errors';
import { BranchName, GitSha, parseOrThrow } from './schemas';

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * The repo's common git dir and this worktree's top level, asked of git.
 * Only the fallback of `locateGitDirs` (gitDirs.ts), for layouts it doesn't
 * read itself. null outside a repo; `worktree` null in a bare repo.
 */
export function gitDirsFromGit(cwd: string): { commonDir: string; worktree: string | null } | null {
  const commonDir = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!commonDir) return null;
  const worktree = git(cwd, ['rev-parse', '--show-toplevel']);
  return { commonDir: path.normalize(commonDir), worktree: worktree ? path.normalize(worktree) : null };
}

export interface GitContext {
  /** Absolute top level of THIS worktree. */
  worktree: string;
  /** null when HEAD is detached. */
  branch: BranchName | null;
  /** null on an unborn branch (no commits yet). */
  head: GitSha | null;
}

export function gitContext(cwd: string): GitContext {
  const worktree = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!worktree) throw new HubError('NOT_A_GIT_REPO', `"${cwd}" is not inside a git work tree.`);
  const branch = git(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const head = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD']);
  return {
    worktree: path.normalize(worktree),
    branch: branch ? parseOrThrow(BranchName, branch, 'branch name reported by git') : null,
    head: head ? parseOrThrow(GitSha, head, 'HEAD reported by git') : null,
  };
}

/**
 * How many commits reachable from HEAD but not from `since` touched any of
 * `paths`. null when it can't be answered (unknown commit, not a repo) —
 * callers treat null as "no information", never as zero.
 */
export function commitsTouchingSince(cwd: string, since: GitSha, paths: string[]): number | null {
  const out = git(cwd, ['rev-list', '--count', `${since}..HEAD`, '--', ...paths]);
  if (out === null || !/^\d+$/.test(out)) return null;
  return Number(out);
}

/** The git operations the domain needs, behind a seam tests can fake. */
export interface GitPort {
  /** null outside a work tree (e.g. an AGENT_HUB_DB hub used from anywhere). */
  context(): GitContext | null;
  commitsTouchingSince(since: GitSha, paths: string[]): number | null;
}

export function createGitPort(cwd: string): GitPort {
  return {
    context() {
      try {
        return gitContext(cwd);
      } catch {
        return null;
      }
    },
    commitsTouchingSince: (since, paths) => commitsTouchingSince(cwd, since, paths),
  };
}

/** True when git ignores `file` (`git check-ignore`); false when it doesn't, or git can't say. */
export function isGitIgnored(cwd: string, file: string): boolean {
  return git(cwd, ['check-ignore', '-q', '--', file]) !== null;
}
