import { describe, expect, it } from 'vitest';

import { AbsolutePath, ProjectId } from './fsPath';

describe('AbsolutePath', () => {
  it.each(['C:\\work\\repo', 'c:/work/repo', '\\\\server\\share\\repo', '/home/dev/repo'])('accepts %j unchanged', (p) => {
    expect(AbsolutePath.parse(p)).toBe(p);
  });

  it.each([
    ['', 'must not be empty'],
    ['work\\repo', 'absolute path'],
    ['./repo', 'absolute path'],
    ['C:repo', 'absolute path'],
    ['C:\\a\0b', 'NUL'],
  ])('rejects %j (%s)', (p, message) => {
    const r = AbsolutePath.safeParse(p);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join('; ')).toContain(message);
  });
});

describe('ProjectId', () => {
  const win = process.platform === 'win32';
  it.each([
    ['D:\\Dev\\Repo\\.git', win ? 'd:\\dev\\repo\\.git' : 'D:\\Dev\\Repo\\.git'],
    ['/home/Dev/repo/.git', win ? '/home/dev/repo/.git' : '/home/Dev/repo/.git'],
  ])('accepts %j as %j (case folded only on Windows)', (p, out) => {
    expect(ProjectId.parse(p)).toBe(out);
  });

  it.each([
    ['', 'must not be empty'],
    ['repo/.git', 'absolute path'],
    ['C:\\a\0b', 'NUL'],
  ])('rejects %j (%s)', (p, message) => {
    const r = ProjectId.safeParse(p);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join('; ')).toContain(message);
  });

  it('is its own brand', () => {
    // @ts-expect-error an AbsolutePath is not a ProjectId
    const p: ProjectId = AbsolutePath.parse('C:\\work\\repo');
    expect(p).toBeTruthy();
  });
});
