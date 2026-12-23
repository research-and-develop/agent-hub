/**
 * The hub context a hook runs with: the payload's cwd, the hook open (no
 * create, no migrate, 500 ms busy timeout), and no git at all. The hub file
 * is machine-wide, so a hook outside any repo still reaches its handler.
 * Git dirs and the project come from the filesystem walk only; a layout the
 * walk can't read (GIT_DIR set, a bare repo) means no worktree and no
 * project, never a spawned `git`.
 */
import { createHubContext, type HubContext } from '../../core/context';
import type { DbOpener } from '../../core/db/open';
import { openForHook } from '../../core/db/open';
import { HubError } from '../../core/errors';
import type { GitPort } from '../../core/git';
import { walkGitDirs, type GitDirFinder } from '../../core/gitDirs';
import type { Logger } from '../../core/log';
import type { AbsolutePath, EpochMs } from '../../core/schemas';

/** Hooks never ask git anything: staleness-by-git is for the inbox, not a hook. */
export const NO_GIT: GitPort = { context: () => null, commitsTouchingSince: () => null };

/** Git dirs for the edit gate's worktree: the walk, or NOT_A_GIT_REPO (the gate then stays quiet). */
export const walkOnly: GitDirFinder = (cwd, env) => {
  const walk = walkGitDirs(cwd, env);
  if (walk.kind === 'found') return walk.dirs;
  throw new HubError('NOT_A_GIT_REPO', `No git repo the hook can read at ${cwd} (${walk.kind === 'none' ? 'none found' : walk.why}).`);
};

export interface HookContextOptions {
  env: NodeJS.ProcessEnv;
  log: Logger;
  now?: () => EpochMs;
  isPidAlive?: (pid: number) => boolean;
  open?: DbOpener;
  findGitDirs?: GitDirFinder;
}

export function createHookContext(cwd: AbsolutePath, opts: HookContextOptions): HubContext {
  return createHubContext({
    cwd,
    env: opts.env,
    log: opts.log,
    git: NO_GIT,
    open: opts.open ?? openForHook,
    findGitDirs: opts.findGitDirs ?? walkOnly,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.isPidAlive ? { isPidAlive: opts.isPidAlive } : {}),
  });
}
