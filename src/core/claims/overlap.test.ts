import { describe, expect, it } from 'vitest';

import { ClaimTargetString } from '../schemas';
import { targetsOverlap } from './overlap';

const t = (s: string) => ClaimTargetString.parse(s);

describe('targetsOverlap', () => {
  it.each<[string, string, boolean]>([
    // files
    ['src/a.ts', 'src/a.ts', true],
    ['src/a.ts', 'src/b.ts', false],
    ['src/a.ts', 'src/a.tsx', false],
    // dirs
    ['src/lib/', 'src/lib/x.ts', true],
    ['src/lib/', 'src/lib/deep/x.ts', true],
    ['src/lib/', 'src/library/x.ts', false], // prefix of a NAME is not containment
    ['src/lib/', 'src/lib/comms/', true],
    ['src/lib/comms/', 'src/lib/', true],
    ['src/lib/', 'src/app/', false],
    ['src/lib/', 'src/lib/x.ts#fn', true],
    // symbols — the "two agents, one file" case
    ['src/a.ts', 'src/a.ts#fn', true],
    ['src/a.ts#fn', 'src/a.ts#fn', true],
    ['src/a.ts#fn', 'src/a.ts#other', false],
    ['src/a.ts#Hub', 'src/a.ts#Hub.close', true],
    ['src/a.ts#Hub', 'src/a.ts#HubError', false],
    ['src/a.ts#fn', 'src/b.ts#fn', false],
    // resources
    ['res:db/agents', 'res:db/agents', true],
    ['res:db/public', 'res:db/public/agents', true],
    ['res:db/agents', 'res:db/agents_archive', false],
    ['res:db/agents', 'res:process/agents', false],
    ['res:port/3543', 'res:port/3543', true],
    ['res:db/src', 'src/', false],
  ])('%s ~ %s → %s', (a, b, expected) => {
    expect(targetsOverlap(t(a), t(b))).toBe(expected);
    expect(targetsOverlap(t(b), t(a))).toBe(expected); // symmetric
  });
});
