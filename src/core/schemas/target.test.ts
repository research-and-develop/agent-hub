import { describe, expect, it } from 'vitest';

import { ClaimTargetString, targetKey, type ClaimTarget } from './target';

describe('ClaimTargetString — decode', () => {
  it.each<[string, unknown, string]>([
    ['src/a.ts', { kind: 'file', path: 'src/a.ts' }, 'src/a.ts'],
    ['.\\src\\a.ts', { kind: 'file', path: 'src/a.ts' }, 'src/a.ts'],
    ['src/lib/', { kind: 'dir', path: 'src/lib' }, 'src/lib/'],
    ['src\\lib\\', { kind: 'dir', path: 'src/lib' }, 'src/lib/'],
    ['src/a.ts#buildSplitOrigin', { kind: 'symbol', path: 'src/a.ts', symbol: 'buildSplitOrigin' }, 'src/a.ts#buildSplitOrigin'],
    ['src\\a.ts#HubError.constructor', { kind: 'symbol', path: 'src/a.ts', symbol: 'HubError.constructor' }, 'src/a.ts#HubError.constructor'],
    ['res:db/sales_estimate_import_items', { kind: 'resource', resource: 'db', name: 'sales_estimate_import_items' }, 'res:db/sales_estimate_import_items'],
    ['res:port/3543', { kind: 'resource', resource: 'port', name: '3543' }, 'res:port/3543'],
    ['  res:process/dev-server  ', { kind: 'resource', resource: 'process', name: 'dev-server' }, 'res:process/dev-server'],
    ['res:db/public.agents', { kind: 'resource', resource: 'db', name: 'public.agents' }, 'res:db/public.agents'],
  ])('%j', (input, object, key) => {
    const target = ClaimTargetString.parse(input);
    expect(target).toEqual(object);
    expect(targetKey(target)).toBe(key);
  });
});

describe('ClaimTargetString — the canonical key round-trips', () => {
  it.each(['src/a.ts', 'src/lib/', 'src/a.ts#fn', 'res:port/3543', 'res:migration/074_po_scope'])('%j', (key) => {
    const target = ClaimTargetString.parse(key);
    expect(ClaimTargetString.encode(target)).toBe(key);
    expect(ClaimTargetString.parse(ClaimTargetString.encode(target))).toEqual(target);
  });

  it('two spellings of one file produce the same key', () => {
    const a = ClaimTargetString.parse('src/lib/x.ts');
    const b = ClaimTargetString.parse('.\\src\\lib\\\\x.ts');
    expect(targetKey(a)).toBe(targetKey(b));
  });
});

describe('ClaimTargetString — rejections explain the expected syntax', () => {
  it.each([
    ['res:db', 'res:<kind>/<name>'],
    ['res:/x', 'res:<kind>/<name>'],
    ['res:db/', 'res:<kind>/<name>'],
    ['res:port/0', 'port resource must be a number from 1 to 65535'],
    ['res:port/http', 'port resource must be a number'],
    ['res:port/70000', 'port resource must be a number'],
    ['src/a.ts#', 'identifier'],
    ['src/a.ts#1abc', 'identifier'],
    ['#fn', 'must name a file or directory'],
    ['../x.ts', 'may not leave the repo'],
  ])('%j', (input, message) => {
    const result = ClaimTargetString.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message).join(' | ')).toContain(message);
  });

  it('an unknown resource kind lists the valid ones', () => {
    const result = ClaimTargetString.safeParse('res:redis/cache');
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['resource']);
  });
});

describe('ClaimTarget — type level', () => {
  it('a hand-built object literal is not a ClaimTarget (paths must be parsed)', () => {
    // @ts-expect-error path is a plain string, not a branded RepoPath
    const t: ClaimTarget = { kind: 'file', path: 'src/a.ts' };
    void t;
  });
});
