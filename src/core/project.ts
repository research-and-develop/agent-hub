/**
 * A session's project: the normalised common git dir of the repo it runs in,
 * so every worktree of one repo is one project.
 *
 * Found from the filesystem walk alone (never `git`), in the MCP server, the
 * CLI and hooks alike, so all three always agree. No project (null) when:
 *   - the cwd is in no repo;
 *   - the walk can't read the layout (bare repo, GIT_DIR and friends);
 *   - the repo's worktree is the home folder (a dotfiles repo), or every
 *     folder under home would share claims.
 * Null is never "the same project" as anything, null included.
 */
import os from 'node:os';
import path from 'node:path';

import { normalizeFsPath, walkGitDirs, type GitDirs } from './gitDirs';
import { ProjectId } from './schemas';

/** How a context finds its project; a port so tests can fix or count it. */
export type ProjectFinder = (cwd: string, env: NodeJS.ProcessEnv) => ProjectId | null;

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The project of already-found git dirs (their paths are normalised by the walk). */
export function projectFromDirs(dirs: GitDirs, homedir: () => string = os.homedir): ProjectId | null {
  if (dirs.worktree !== null && samePath(dirs.worktree, normalizeFsPath(homedir()))) return null;
  return ProjectId.parse(dirs.commonDir);
}

/** The default finder: the walk from `cwd`, or null. */
export const projectOf: ProjectFinder = (cwd, env) => {
  const walk = walkGitDirs(cwd, env);
  return walk.kind === 'found' ? projectFromDirs(walk.dirs) : null;
};

/** False when either side is null: two sessions outside any repo share nothing path-scoped. */
export function sameProject(a: ProjectId | null, b: ProjectId | null): boolean {
  return a !== null && b !== null && a === b;
}

/**
 * The name people know a project by: the main worktree's folder
 * (`…\agent-hub\.git` → `agent-hub`), or the git dir's own name without
 * `.git` for other layouts (a submodule's `.git\modules\lib` → `lib`). The
 * id is case-folded on Windows; the real path gives back the case on disk.
 */
export function projectDisplayName(project: ProjectId): string {
  const real = normalizeFsPath(project);
  const base = path.basename(real);
  const name = base.toLowerCase() === '.git' ? path.basename(path.dirname(real)) : base.replace(/\.git$/i, '');
  return name || base;
}

/**
 * A name fragment for default agent names: lowercase, runs of anything but
 * `[a-z0-9]` → `-`, no `-` at either end, at most `max` characters. Empty
 * when nothing usable is left (the caller falls back to `agent`).
 */
export function nameSlug(text: string, max: number): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, Math.max(0, max))
    .replace(/-+$/, '');
}
