/**
 * RepoPath: a path INSIDE the repo, in the one canonical form every agent
 * compares against.
 *
 * Agents send paths in every shape — `src\lib\x.ts` from a Windows shell,
 * `./src/lib/x.ts`, `src//lib/x.ts/`. Claims and messages match on exact
 * strings, so all of these must collapse to `src/lib/x.ts` BEFORE storage, or
 * two agents claim "different" paths that are the same file.
 *
 * Canonical form: POSIX separators, repo-relative, no `.`/`..`/empty
 * segments, no trailing slash. Case is preserved (git is case-sensitive even
 * where the filesystem is not).
 *
 * Validity is Windows-strict even on POSIX: a path that cannot exist on
 * Windows cannot be shared by agents on Windows, so it is rejected up front.
 */
import { z } from 'zod';

export const MAX_REPO_PATH = 1024;

const WINDOWS_FORBIDDEN = /[<>:"|?*\u0000-\u001F]/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/** Pure normalisation. Validation is a separate step on the result. */
export function normalizeRepoPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg, i) => seg !== '.' && (seg !== '' || i === 0))
    .join('/')
    .replace(/\/+$/, '');
}

/**
 * The first rule a NORMALISED path breaks, or null when it is valid.
 * Normalisation keeps a leading "/" (and turns "\\server\share" into
 * "/server/share"), so absolute inputs are still recognisable here.
 */
export function repoPathProblem(path: string): string | null {
  if (/^[A-Za-z]:/.test(path) || path.startsWith('/')) {
    return 'must be relative to the repo root (e.g. "src/lib/x.ts"), not an absolute path';
  }
  if (path === '') return 'must name a file or directory inside the repo';
  if (path.length > MAX_REPO_PATH) return `must be at most ${MAX_REPO_PATH} characters`;
  for (const seg of path.split('/')) {
    if (seg === '..') return 'must not contain ".." — paths may not leave the repo';
    if (WINDOWS_FORBIDDEN.test(seg)) return `segment "${seg}" contains a character Windows forbids (< > : " | ? * or a control character)`;
    if (/[. ]$/.test(seg)) return `segment "${seg}" ends with "." or a space, which Windows silently strips`;
    if (WINDOWS_RESERVED.test(seg)) return `segment "${seg}" is a reserved device name on Windows`;
  }
  return null;
}

// overwrite + superRefine, NOT transform: a transform cannot run backwards,
// and RepoPath sits inside codec outputs (ClaimTargetString) that must encode.
export const RepoPath = z
  .string()
  .overwrite(normalizeRepoPath)
  .superRefine((path, ctx) => {
    const problem = repoPathProblem(path);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  })
  .brand<'RepoPath'>()
  .meta({
    description: 'A repo-relative path with "/" separators, e.g. "src/lib/db/queries/agents/list.ts". Backslashes and "./" are accepted and normalised.',
  });
export type RepoPath = z.output<typeof RepoPath>;
