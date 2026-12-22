/**
 * The repo path an edit tool is about to write, as claims spell it.
 *
 * A harness reports the file as the agent typed it: relative to its cwd,
 * absolute, `\\?\`-prefixed, through a junction or symlink, or a new file in
 * directories that don't exist yet. The nearest existing ancestor is resolved
 * to its real path (junctions, 8.3 names, on-disk case) and the missing
 * segments are put back, then the result is taken relative to the worktree's
 * real path (`GitDirs.worktree` is already real). Anything outside the
 * worktree, or not a valid RepoPath, is null: the gate has nothing to say.
 *
 * Reads the filesystem only; never spawns anything.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

import { RepoPath } from '../schemas';

/** `\\?\C:\x` → `C:\x`; `\\?\UNC\server\share\x` → `\\server\share\x`. */
export function stripLongPathPrefix(p: string): string {
  if (/^\\\\\?\\UNC\\/i.test(p)) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

/** Real path of the nearest existing ancestor, plus the segments that don't exist yet. */
export function realPathAllowingMissing(abs: string): string | null {
  let head = abs;
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync.native(head), ...missing);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return null;
      missing.unshift(path.basename(head));
      head = parent;
    }
  }
}

/** The real absolute path an edit targets (see the header), or null for an unusable input. */
export function editFullPath(cwd: string, raw: string): string | null {
  if (raw.trim() === '' || raw.includes('\0')) return null;
  return realPathAllowingMissing(path.resolve(cwd, stripLongPathPrefix(raw)));
}

export function editRepoPath(cwd: string, raw: string, worktree: string): RepoPath | null {
  const full = editFullPath(cwd, raw);
  if (full === null) return null;
  const rel = path.relative(worktree, full);
  if (rel === '' || path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) return null;
  const parsed = RepoPath.safeParse(rel);
  return parsed.success ? parsed.data : null;
}
