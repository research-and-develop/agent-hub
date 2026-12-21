/**
 * Filesystem paths outside the repo's own `RepoPath` namespace: what a
 * harness reports as its working directory, for example.
 */
import path from 'node:path';

import { z } from 'zod';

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
