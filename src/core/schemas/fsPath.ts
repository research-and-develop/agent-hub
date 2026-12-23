/**
 * Filesystem paths outside the repo's own `RepoPath` namespace: what a
 * harness reports as its working directory, for example.
 */
import path from 'node:path';

import { z } from '../z';

/**
 * An absolute path in the OS's own form (`C:\work\repo`, `\\server\share\x`,
 * `/home/dev/repo`). Kept as given: comparisons go through
 * `normalizeFsPath` (core/gitDirs.ts), which needs the real filesystem.
 */
export const AbsolutePath = z
  .string()
  .min(1, 'must not be empty')
  .max(32_767, 'must be at most 32767 characters')
  .refine((s) => !s.includes('\0'), 'must not contain a NUL character')
  .refine((s) => path.win32.isAbsolute(s) || path.posix.isAbsolute(s), 'must be an absolute path (e.g. "C:\\\\work\\\\repo")')
  .brand<'AbsolutePath'>();
export type AbsolutePath = z.output<typeof AbsolutePath>;

/**
 * A project: the normalised common git dir of a repository, shared by every
 * worktree of it (`d:\dev\agent-hub\.git`). Found by `projectOf`
 * (core/project.ts) from the filesystem walk; parse only folds case on
 * Windows, where paths compare case-insensitively. NULL in the DB means "no
 * readable repo", and two NULLs are never the same project.
 */
export const ProjectId = z
  .string()
  .min(1, 'must not be empty')
  .max(32_767, 'must be at most 32767 characters')
  .refine((s) => !s.includes('\0'), 'must not contain a NUL character')
  .refine((s) => path.win32.isAbsolute(s) || path.posix.isAbsolute(s), 'must be an absolute path to a git dir (e.g. "d:\\\\work\\\\repo\\\\.git")')
  .overwrite((s) => (process.platform === 'win32' ? s.toLowerCase() : s))
  .brand<'ProjectId'>();
export type ProjectId = z.output<typeof ProjectId>;
