/**
 * Finding the repo's git dirs by reading the filesystem, without spawning git.
 *
 * Hooks run on every agent tool call and spawning git costs ~55 ms each time,
 * so the common layouts are read directly:
 *   - `<root>/.git/` directory — a plain repo;
 *   - `<root>/.git` file with `gitdir: <dir>` — a linked worktree (its gitdir
 *     holds a `commondir` file pointing at the shared dir) or a submodule (no
 *     `commondir`: its gitdir is its common dir).
 * Anything else (GIT_DIR and friends, bare repos, malformed files, a cwd
 * inside a git dir, which looks bare from where the walk meets it) falls back
 * to `git rev-parse`, so the answer always matches git. "No repo at all" does
 * NOT fall back: a hook in a non-git folder must stay cheap.
 *
 * Not modelled: `core.worktree` in a repo's config. Such a repo resolves to
 * the directory holding `.git`.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { HubError } from './errors';
import { gitDirsFromGit } from './git';

export interface GitDirs {
  /** The common git dir, shared by every worktree: the hub file lives here. */
  commonDir: string;
  /** Top level of THIS worktree; null for a bare repo. */
  worktree: string | null;
}

/** How a context finds git dirs; a port so tests can count or fake it. */
export type GitDirFinder = (cwd: string, env: NodeJS.ProcessEnv) => GitDirs;

export type GitDirWalk =
  | { kind: 'found'; dirs: GitDirs }
  | { kind: 'none' }
  | { kind: 'unrecognised'; why: string };

/**
 * One spelling per directory: real path (junctions, 8.3 names and case as
 * stored on disk), upper-case drive letter, no trailing separator. A path
 * that does not exist is only resolved and normalised. Used for git dirs and
 * for stored `agents.worktree` values, so the two compare equal.
 */
export function normalizeFsPath(p: string): string {
  let out: string;
  try {
    out = realpathSync.native(p);
  } catch {
    out = path.resolve(p);
  }
  out = path.normalize(out);
  if (/^[a-z]:/.test(out)) out = out[0]!.toUpperCase() + out.slice(1);
  const root = path.parse(out).root;
  while (out.length > root.length && /[\\/]$/.test(out)) out = out.slice(0, -1);
  return out;
}

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function kindOf(p: string): 'file' | 'dir' | null {
  try {
    const s = statSync(p);
    return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

const readText = (p: string) => readFileSync(p, 'utf8').replace(/^\uFEFF/, '');

/** A git dir from a `.git` file or directory, or why it isn't recognised. */
function gitDirAt(dotGit: string, kind: 'file' | 'dir'): { gitDir: string } | { why: string } {
  if (kind === 'dir') return { gitDir: dotGit };
  const line = /^gitdir:[ \t]*(.+?)[ \t]*\r?$/m.exec(readText(dotGit));
  if (!line?.[1]) return { why: `${dotGit} has no "gitdir:" line` };
  return { gitDir: path.resolve(path.dirname(dotGit), line[1]) };
}

/** Walk up from `cwd` reading only the filesystem. */
export function walkGitDirs(cwd: string, env: NodeJS.ProcessEnv): GitDirWalk {
  for (const name of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'] as const) {
    if (env[name]) return { kind: 'unrecognised', why: `${name} is set` };
  }
  const ceilings = (env.GIT_CEILING_DIRECTORIES ?? '')
    .split(path.delimiter)
    .filter((c) => c && path.isAbsolute(c))
    .map(normalizeFsPath);
  let dir = normalizeFsPath(cwd);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    const kind = kindOf(dotGit);
    if (kind) {
      const at = gitDirAt(dotGit, kind);
      if ('why' in at) return { kind: 'unrecognised', why: at.why };
      const gitDir = normalizeFsPath(at.gitDir);
      if (kindOf(path.join(gitDir, 'HEAD')) !== 'file') return { kind: 'unrecognised', why: `${gitDir} has no HEAD` };
      const commonFile = path.join(gitDir, 'commondir');
      const commonDir =
        kindOf(commonFile) === 'file' ? normalizeFsPath(path.resolve(gitDir, readText(commonFile).trim())) : gitDir;
      return { kind: 'found', dirs: { commonDir, worktree: dir } };
    }
    if (kindOf(path.join(dir, 'HEAD')) === 'file' && kindOf(path.join(dir, 'objects')) === 'dir') {
      return { kind: 'unrecognised', why: `${dir} looks like a bare repository` };
    }
    const parent = path.dirname(dir);
    if (parent === dir || ceilings.some((c) => samePath(c, parent))) return { kind: 'none' };
    dir = parent;
  }
}

/** The default finder: the walk, with git as the fallback for odd layouts. */
export const locateGitDirs: GitDirFinder = (cwd, env) => {
  const walk = walkGitDirs(cwd, env);
  if (walk.kind === 'found') return walk.dirs;
  if (walk.kind === 'none') throw notAGitRepo(cwd);
  const fromGit = gitDirsFromGit(cwd);
  if (!fromGit) throw notAGitRepo(cwd);
  return {
    commonDir: normalizeFsPath(fromGit.commonDir),
    worktree: fromGit.worktree === null ? null : normalizeFsPath(fromGit.worktree),
  };
};

export function notAGitRepo(cwd: string): HubError {
  return new HubError(
    'NOT_A_GIT_REPO',
    `"${cwd}" is not inside a git repository agent-hub can read, so it has no project: file and symbol claims need one. Messages and res:… claims work anywhere; for files, run from the repo.`,
  );
}
