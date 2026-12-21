import { describe, expect, it } from 'vitest';

import { AbsolutePath } from './fsPath';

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
