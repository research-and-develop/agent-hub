import { describe, expect, it } from 'vitest';

import { MAX_REPO_PATH, RepoPath } from './repoPath';

describe('RepoPath — normalises every shape agents send to one canonical form', () => {
  it.each([
    ['src/lib/x.ts', 'src/lib/x.ts'],
    ['src\\lib\\x.ts', 'src/lib/x.ts'],
    ['./src/lib/x.ts', 'src/lib/x.ts'],
    ['.\\src\\lib\\x.ts', 'src/lib/x.ts'],
    ['src//lib/./x.ts/', 'src/lib/x.ts'],
    ['  src/x.ts  ', 'src/x.ts'],
    ['Src/Readme.MD', 'Src/Readme.MD'], // case preserved: git is case-sensitive
    ['.github/workflows/ci.yml', '.github/workflows/ci.yml'],
    ['docs/my notes/a.md', 'docs/my notes/a.md'],
    ['src/console.ts', 'src/console.ts'], // "con" only reserved as a whole name
  ])('%j → %j', (input, expected) => {
    expect(RepoPath.parse(input)).toBe(expected);
  });

  it('is idempotent: a canonical path parses to itself', () => {
    const once = RepoPath.parse('.\\src\\\\lib\\x.ts\\');
    expect(RepoPath.parse(once)).toBe(once);
  });
});

describe('RepoPath — rejects what cannot be shared safely, saying why', () => {
  it.each([
    ['', 'must name a file or directory'],
    ['./', 'must name a file or directory'],
    ['/etc/passwd', 'relative to the repo root'],
    ['C:\\dev\\x.ts', 'relative to the repo root'],
    ['c:/dev/x.ts', 'relative to the repo root'],
    ['\\\\server\\share\\x.ts', 'relative to the repo root'],
    ['../outside.ts', 'may not leave the repo'],
    ['src/../../x.ts', 'may not leave the repo'],
    ['src/a:b.ts', 'Windows forbids'],
    ['src/what?.ts', 'Windows forbids'],
    ['src/a|b.ts', 'Windows forbids'],
    ['src/trailing.', 'Windows silently strips'],
    ['src/trailing /x.ts', 'Windows silently strips'],
    ['src/CON', 'reserved device name'],
    ['src/nul.txt', 'reserved device name'],
    ['src/com1.ts', 'reserved device name'],
    ['a'.repeat(MAX_REPO_PATH + 1), `at most ${MAX_REPO_PATH}`],
  ])('%j', (input, message) => {
    const result = RepoPath.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain(message);
  });

  it('accepts only strings', () => {
    expect(RepoPath.safeParse(42).success).toBe(false);
  });
});
