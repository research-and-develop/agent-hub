import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../agents/register';
import type { HubContext } from '../context';
import { ClaimInput, RegisterInput, RepoPath, newSessionId, type SessionId } from '../schemas';
import { TEST_PROJECT, sharedHub } from '../testContext';
import { claimTarget } from './claim';
import { gateClaims, gateVerdict, type Gated } from './gate';
import type { HeldClaim } from './queries';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

const REPO = 'D:\\dev\\repo'; // where fakeGit registers agents
const findGitDirs = () => ({ commonDir: 'D:\\dev\\repo\\.git', worktree: REPO });
const HERE = { project: TEST_PROJECT, worktree: REPO };

function agent(name: string): { ctx: HubContext; id: SessionId } {
  const ctx = hub.agent({ findGitDirs });
  return { ctx, id: registerAgent(ctx, RegisterInput.parse({ name, task: 't' })).agent.session_id };
}
const claim = (ctx: HubContext, target: string, allowOverlap = false) =>
  claimTarget(ctx, ClaimInput.parse({ target, reason: 'r', allowOverlap }));
const file = (p: string) => RepoPath.parse(p);

describe('gateVerdict (pure)', () => {
  const me = newSessionId();
  const other = newSessionId();
  const c = (session: SessionId, kind: HeldClaim['target_kind'], sameWorktree = true): Gated => ({
    claim: { session_id: session, target_kind: kind },
    sameWorktree,
  });
  it.each<[string, Gated[], SessionId | null, string]>([
    ['nothing', [], me, 'allow'],
    ['only mine', [c(me, 'symbol')], me, 'allow'],
    ['other file, same worktree', [c(other, 'file')], me, 'deny'],
    ['other dir, same worktree', [c(other, 'dir')], me, 'deny'],
    ['other file, other worktree', [c(other, 'file', false)], me, 'note'],
    ['other symbol', [c(other, 'symbol')], me, 'note'],
    ['other file + my file', [c(other, 'file'), c(me, 'file')], me, 'allow'],
    ['other file + my dir', [c(other, 'file'), c(me, 'dir')], me, 'allow'],
    ['other file + my symbol', [c(other, 'file'), c(me, 'symbol')], me, 'deny'],
    ['unregistered, other file', [c(other, 'file')], null, 'deny'],
    ['unregistered, other symbol', [c(other, 'symbol')], null, 'note'],
  ])('%s → %s', (_name, claims, who, want) => expect(gateVerdict(claims, who).kind).toBe(want));
});

describe('gateClaims', () => {
  it("keeps my own claims while my session looks stale (a sleeping laptop still owns them); others' stale claims drop", () => {
    const me = agent('me');
    const alice = agent('alice');
    claim(me.ctx, 'src/a.ts');
    claim(alice.ctx, 'src/a.ts', true);
    me.ctx.db().prepare('UPDATE agents SET heartbeat_at = heartbeat_at - 600000').run();
    const got = gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), me.id, HERE).map((g) => g.claim.agent_name);
    expect(got).toEqual(['me']);
  });

  it.each([
    [true, ['alice']],
    [false, []],
  ])('foldCase %s: a claim spelled in another case matches only when folding', (foldCase, want) => {
    claim(agent('alice').ctx, 'SRC/A.ts');
    expect(gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), null, HERE, { foldCase }).map((g) => g.claim.agent_name)).toEqual(want);
  });

  it('a symbol in the file and a dir above it overlap; a sibling file and a resource do not', () => {
    const alice = agent('alice');
    claim(alice.ctx, 'src/a.ts#f');
    claim(alice.ctx, 'src/');
    claim(alice.ctx, 'src/b.ts');
    claim(alice.ctx, 'res:db/src');
    const got = gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), null, HERE).map((g) => g.claim.target_key);
    expect(got).toHaveLength(2);
    expect(got).toContainEqual({ kind: 'symbol', path: 'src/a.ts', symbol: 'f' });
    expect(got).toContainEqual({ kind: 'dir', path: 'src' });
  });

  it("sameWorktree compares the holder's registered worktree with the edit's", () => {
    claim(agent('alice').ctx, 'src/a.ts'); // fakeGit registers in D:\dev\repo
    expect(gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), null, HERE)[0]?.sameWorktree).toBe(true);
    expect(gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), null, { ...HERE, worktree: 'D:\\dev\\repo-wt2' })[0]?.sameWorktree).toBe(false);
  });

  it('only claims of the edited file\'s project count: the same path in another repo is another file', () => {
    claim(agent('alice').ctx, 'src/a.ts');
    const other = hub.agent({ project: 'D:\\dev\\other' });
    registerAgent(other, RegisterInput.parse({ name: 'bob', task: 't' }));
    claim(other, 'src/a.ts');
    expect(gateClaims(hub.agent({ findGitDirs }), file('src/a.ts'), null, HERE).map((g) => g.claim.agent_name)).toEqual(['alice']);
  });
});
