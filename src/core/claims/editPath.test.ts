import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { normalizeFsPath } from '../gitDirs';
import { editRepoPath, stripLongPathPrefix } from './editPath';

const base = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-editpath-'));
const repo = normalizeFsPath(path.join(base, 'repo'));
mkdirSync(path.join(repo, 'src', 'lib'), { recursive: true });
writeFileSync(path.join(repo, 'src', 'lib', 'Auth.ts'), '');
mkdirSync(path.join(base, 'elsewhere'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const win = process.platform === 'win32';

describe('stripLongPathPrefix', () => {
  it.each([
    ['\\\\?\\C:\\work\\x.ts', 'C:\\work\\x.ts'],
    ['\\\\?\\UNC\\server\\share\\x.ts', '\\\\server\\share\\x.ts'],
    ['\\\\?\\unc\\server\\share\\x.ts', '\\\\server\\share\\x.ts'],
    ['C:\\work\\x.ts', 'C:\\work\\x.ts'],
    ['\\\\server\\share\\x.ts', '\\\\server\\share\\x.ts'],
    ['src/x.ts', 'src/x.ts'],
  ])('%s → %s', (input, want) => expect(stripLongPathPrefix(input)).toBe(want));
});

describe('editRepoPath', () => {
  it.each([
    ['absolute, existing', path.join(repo, 'src', 'lib', 'Auth.ts'), repo, 'src/lib/Auth.ts'],
    ['relative to cwd', 'lib/Auth.ts', path.join(repo, 'src'), 'src/lib/Auth.ts'],
    ['relative with ./ and ..', './lib/../lib/Auth.ts', path.join(repo, 'src'), 'src/lib/Auth.ts'],
    ['new file in new dirs', path.join(repo, 'src', 'new', 'deep', 'x.ts'), repo, 'src/new/deep/x.ts'],
    ['forward slashes', `${repo.replace(/\\/g, '/')}/src/lib/Auth.ts`, repo, 'src/lib/Auth.ts'],
  ])('%s', (_name, raw, cwd, want) => expect(editRepoPath(cwd, raw, repo)).toBe(want));

  it.each([
    ['outside the repo', path.join(base, 'elsewhere', 'x.ts')],
    ['escaping with ..', '../elsewhere/x.ts'],
    ['the worktree itself', '.'],
    ['empty', ''],
    ['a NUL byte', 'src/a\0b.ts'],
  ])('%s → null', (_name, raw) => expect(editRepoPath(repo, raw, repo)).toBeNull());

  it('a file named "..x" inside the repo is not "outside"', () => {
    expect(editRepoPath(repo, '..x.ts', repo)).toBe('..x.ts');
  });

  it.runIf(win)('\\\\?\\-prefixed absolute path', () => {
    expect(editRepoPath(repo, `\\\\?\\${path.join(repo, 'src', 'lib', 'Auth.ts')}`, repo)).toBe('src/lib/Auth.ts');
  });

  it.runIf(win)('case-different spelling of an existing file → its on-disk case', () => {
    expect(editRepoPath(repo, path.join(repo.toUpperCase(), 'SRC', 'LIB', 'auth.ts'), repo)).toBe('src/lib/Auth.ts');
  });

  it.runIf(win)('a different drive → null', () => {
    const other = repo.startsWith('Z:') ? 'Y:\\x.ts' : 'Z:\\x.ts';
    expect(editRepoPath(repo, other, repo)).toBeNull();
  });

  it.runIf(win)('repo reached through a junction → the real repo path', () => {
    const link = path.join(base, 'via-junction');
    symlinkSync(repo, link, 'junction');
    expect(editRepoPath(link, path.join(link, 'src', 'lib', 'Auth.ts'), repo)).toBe('src/lib/Auth.ts');
    expect(editRepoPath(link, 'src/brand/new.ts', repo)).toBe('src/brand/new.ts');
  });
});
