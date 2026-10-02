import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../agents/register';
import { STALE_AFTER_MS } from '../agents/liveness';
import { heartbeat } from '../agents/heartbeat';
import { HubError } from '../errors';
import { ClaimInput, ClaimTargetString, RegisterInput, ReleaseInput, TargetsInput } from '../schemas';
import { sharedHub } from '../testContext';
import { claimTarget, releaseClaims } from './claim';
import { checkConflicts, whoOwns } from './whoOwns';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string, task = 'testing') {
  const ctx = hub.agent();
  registerAgent(ctx, RegisterInput.parse({ name, task }));
  return ctx;
}
const claim = (ctx: ReturnType<typeof agent>, target: string, extra: Record<string, unknown> = {}) =>
  claimTarget(ctx, ClaimInput.parse({ target, reason: `working on ${target}`, ...extra }));
const target = (s: string) => ClaimTargetString.parse(s);

describe('claim', () => {
  it('records a claim with the default 2h TTL, normalising the target', () => {
    const a = agent('a');
    expect(claim(a, '.\\src\\lib\\')).toMatchObject({ claim: 'src/lib/', expires: 'in 2h', renewed: false, overlapping: [] });
  });

  it('claiming again renews instead of stacking', () => {
    const a = agent('a');
    claim(a, 'src/a.ts');
    hub.clock.advance(60_000);
    const again = claimTarget(a, ClaimInput.parse({ target: 'src/a.ts', reason: 'still on it', ttl: '30m' }));
    expect(again).toMatchObject({ renewed: true, reason: 'still on it', expires: 'in 30m' });
    expect(whoOwns(a, target('src/a.ts')).owners).toHaveLength(1);
  });

  it('an overlapping claim is refused with the holder, its claim and reason', () => {
    const a = agent('public-api');
    claim(a, 'src/lib/comms/');
    const b = agent('receivable-fix');
    let caught: unknown;
    try {
      claim(b, 'src/lib/comms/send.ts#sendEmail');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HubError);
    expect((caught as HubError).code).toBe('CONFLICT');
    expect((caught as HubError).message).toMatch(/public-api holds src\/lib\/comms\/ \("working on src\/lib\/comms\/"/);
    expect(whoOwns(b, target('src/lib/comms/send.ts')).owners.map((o) => o.agent)).toEqual(['public-api']);
  });

  it('allowOverlap claims anyway and reports what it overlaps', () => {
    claim(agent('a'), 'src/a.ts#one');
    const b = agent('b');
    expect(claim(b, 'src/a.ts#two').overlapping).toEqual([]); // siblings never overlap
    const forced = claim(b, 'src/a.ts', { allowOverlap: true });
    expect(forced.overlapping.map((o) => o.claim)).toEqual(['src/a.ts#one']);
  });

  it('expired claims and claims of dead sessions do not block', () => {
    const a = agent('a');
    claim(a, 'src/a.ts', { ttl: '1m' });
    const b = agent('b');
    hub.clock.advance(61_000);
    heartbeat(b);
    expect(() => claim(b, 'src/a.ts')).not.toThrow();

    const c = agent('c');
    claim(c, 'res:port/3543');
    hub.clock.advance(STALE_AFTER_MS + 1);
    heartbeat(b);
    expect(() => claim(b, 'res:port/3543')).not.toThrow(); // c went silent → swept → released
  });

  it('re-claiming your own lapsed claim works (no unique-index collision)', () => {
    const a = agent('a');
    claim(a, 'src/a.ts', { ttl: '1m' });
    hub.clock.advance(61_000);
    heartbeat(a);
    expect(claim(a, 'src/a.ts').renewed).toBe(false);
  });
});

describe('release', () => {
  it('releases one target or all, idempotently', () => {
    const a = agent('a');
    claim(a, 'src/a.ts');
    claim(a, 'src/b.ts');
    expect(releaseClaims(a, ReleaseInput.parse({ target: './src/a.ts' }))).toEqual({ released: ['src/a.ts'] });
    expect(releaseClaims(a, ReleaseInput.parse({ target: 'src/a.ts' }))).toEqual({ released: [] });
    expect(releaseClaims(a, ReleaseInput.parse({ all: true }))).toEqual({ released: ['src/b.ts'] });
  });

  it('requires exactly one of target / all', () => {
    expect(ReleaseInput.safeParse({}).success).toBe(false);
    expect(ReleaseInput.safeParse({ target: 'src/a.ts', all: true }).success).toBe(false);
  });
});

describe('who_owns / check_conflicts', () => {
  it('with no claim, who_owns lists the live agents to ask', () => {
    const a = agent('a', 'refactoring comms');
    agent('b', 'fixing receivables');
    const result = whoOwns(a, target('src/x.ts'));
    expect(result.owners).toEqual([]);
    expect(result.liveAgents).toEqual([
      { name: 'a', task: 'refactoring comms', you: true },
      { name: 'b', task: 'fixing receivables', you: false },
    ]);
    expect(result.hint).toContain('Nobody has claimed src/x.ts');
  });

  it('who_owns names the owner to ask', () => {
    const a = agent('a');
    claim(a, 'res:db/sales_estimate_import_items');
    const b = agent('b');
    expect(whoOwns(b, target('res:db/sales_estimate_import_items')).hint).toBe('Ask a before touching res:db/sales_estimate_import_items.');
  });

  it("check_conflicts splits targets into other agents' conflicts and clear ones, ignoring your own", () => {
    const a = agent('a');
    claim(a, 'src/lib/');
    const b = agent('b');
    claim(b, 'src/app/page.tsx');
    const report = checkConflicts(b, TargetsInput.parse({ targets: ['src/lib/x.ts', 'src/app/page.tsx', 'docs/'] }).targets);
    expect(report.conflicts.map((c) => [c.target, c.owners.map((o) => o.agent)])).toEqual([['src/lib/x.ts', ['a']]]);
    expect(report.clear).toEqual(['src/app/page.tsx', 'docs/']);
  });
});
