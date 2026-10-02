/** Git datatypes: commit ids and branch names. */
import { z } from 'zod';

/**
 * A full commit id, lowercase: 40 hex (SHA-1) or 64 hex (SHA-256 repos).
 * Abbreviations are rejected on purpose — they stop being unique as the repo
 * grows, and a message's "sent at HEAD" must keep pointing at one commit.
 */
export const GitSha = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'must be a full 40- or 64-character commit id')
  .brand<'GitSha'>();
export type GitSha = z.output<typeof GitSha>;

/** For humans: the 8-character prefix used in digests ("as of c69f3824"). */
export const shortSha = (sha: GitSha): string => sha.slice(0, 8);

/**
 * A branch name per `git check-ref-format --branch`, checked without
 * spawning git. Returns the first rule broken, or null when valid.
 */
export function refNameProblem(name: string): string | null {
  if (name === '' || name === '@') return 'must not be empty or "@"';
  if (name.startsWith('-')) return 'must not start with "-"';
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return 'must not have empty path components';
  if (name.endsWith('.')) return 'must not end with "."';
  if (name.includes('..')) return 'must not contain ".."';
  if (name.includes('@{')) return 'must not contain "@{"';
  if (/[\u0000- \u007F~^:?*[\\]/.test(name)) return 'must not contain spaces, control characters or any of ~ ^ : ? * [ \\';
  for (const part of name.split('/')) {
    if (part.startsWith('.')) return 'no path component may start with "."';
    if (part.endsWith('.lock')) return 'no path component may end with ".lock"';
  }
  return null;
}

export const BranchName = z
  .string()
  .trim()
  .max(255, 'must be at most 255 characters')
  .superRefine((name, ctx) => {
    const problem = refNameProblem(name);
    if (problem) ctx.addIssue({ code: 'custom', message: `invalid branch name: ${problem}` });
  })
  .brand<'BranchName'>();
export type BranchName = z.output<typeof BranchName>;
