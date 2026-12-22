/**
 * P1: file, dir and symbol claims belong to one project; resource claims are
 * machine-wide; a session with no project can't use path targets.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../agents/register';
import type { HubContext } from '../context';
import type { HubError } from '../errors';
import { BranchName, ClaimInput, ClaimTarget, ClaimTargetString, RegisterInput } from '../schemas';
import { TEST_HEAD, fakeGit, sharedHub } from '../testContext';
import { claimTarget } from './claim';
import { checkConflicts, whoOwns } from './whoOwns';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

const X = 'D:\\dev\\x';
const Y = 'D:\\dev\\y';

function agent(name: string, project: string | null, over: Parameters<typeof hub.agent>[0] = {}): HubContext {
  const ctx = hub.agent({ project, ...over });
  registerAgent(ctx, RegisterInput.parse({ name, task: `${name}'s task` }));
  return ctx;
}
const claim = (ctx: HubContext, target: string) => claimTarget(ctx, ClaimInput.parse({ target, reason: 'working on it' }));
const target = (s: string): ClaimTarget => ClaimTargetString.parse(s);

describe('path claims are per project', () => {
  it('the same path in two projects: both claims succeed, neither sees the other', () => {
    const a = agent('a', X);
    const b = agent('b', Y);
    expect(claim(a, 'src/a.ts').overlapping).toEqual([]);
    expect(claim(b, 'src/a.ts').overlapping).toEqual([]);
    expect(whoOwns(a, target('src/a.ts')).owners.map((o) => o.agent)).toEqual(['a']);
    expect(whoOwns(b, target('src/')).owners.map((o) => o.agent)).toEqual(['b']);
    expect(checkConflicts(a, [target('src/a.ts')]).conflicts).toEqual([]);
  });

  it('a claim stores the project of the agent row; a resource claim stores none', () => {
    const a = agent('a', X);
    claim(a, 'src/a.ts');
    claim(a, 'res:port/3000');
    const rows = a.db().prepare('SELECT target_key AS t, project AS p FROM claims ORDER BY target_key').all();
    expect(rows.map((r) => ({ ...r }))).toEqual([
      { t: 'res:port/3000', p: null },
      { t: 'src/a.ts', p: a.project() },
    ]);
  });

  it('two worktrees of one repo are one project: their claims still overlap', () => {
    const a = agent('a', X);
    const wt2 = fakeGit({ context: () => ({ worktree: 'D:\\dev\\x-wt2', branch: BranchName.parse('side'), head: TEST_HEAD }) });
    const b = agent('b', X, { git: wt2 });
    claim(a, 'src/a.ts');
    expect(() => claim(b, 'src/a.ts')).toThrow(expect.objectContaining({ code: 'CONFLICT' }) as HubError);
  });

  it("who_owns lists only this project's live agents when a path is unclaimed", () => {
    const a = agent('a', X);
    agent('b', Y);
    agent('c', X);
    expect(whoOwns(a, target('src/free.ts')).liveAgents?.map((l) => l.name)).toEqual(['a', 'c']);
  });
});

describe('resource claims are machine-wide', () => {
  it('res:port/3000 from X overlaps the same claim from Y and from a session outside any repo', () => {
    claim(agent('a', X), 'res:port/3000');
    expect(() => claim(agent('b', Y), 'res:port/3000')).toThrow(expect.objectContaining({ code: 'CONFLICT' }) as HubError);
    expect(() => claim(agent('n', null), 'res:port/3000')).toThrow(expect.objectContaining({ code: 'CONFLICT' }) as HubError);
  });

  it('an unclaimed resource: who_owns lists every live agent on the machine', () => {
    const a = agent('a', X);
    agent('b', Y);
    agent('n', null);
    expect(whoOwns(a, target('res:db/main')).liveAgents?.map((l) => l.name)).toEqual(['a', 'b', 'n']);
  });
});

describe('a session outside any repo', () => {
  it.each([
    ['hub_claim', (ctx: HubContext) => claim(ctx, 'src/a.ts')],
    ['hub_who_owns', (ctx: HubContext) => whoOwns(ctx, target('src/a.ts'))],
    ['hub_check_conflicts', (ctx: HubContext) => checkConflicts(ctx, [target('res:port/1'), target('src/a.ts'), target('lib/')])],
  ])('%s with a path target → NOT_A_GIT_REPO naming the tool and the paths', (tool, act) => {
    const n = agent('n', null);
    try {
      act(n);
      expect.unreachable();
    } catch (e) {
      expect((e as HubError).code).toBe('NOT_A_GIT_REPO');
      expect((e as HubError).message).toContain(`${tool} needs a git repository for path targets`);
      expect((e as HubError).message).toContain('src/a.ts');
      expect((e as HubError).message).not.toContain('res:port/1');
    }
  });

  it('resource targets work: claim, who_owns, check_conflicts', () => {
    const n = agent('n', null);
    claim(agent('a', X), 'res:db/main');
    expect(whoOwns(n, target('res:db/main')).owners.map((o) => o.agent)).toEqual(['a']);
    expect(checkConflicts(n, [target('res:db/main'), target('res:port/9')]).clear).toEqual(['res:port/9']);
    expect(claim(n, 'res:port/9').claim).toBe('res:port/9');
  });

  it("a legacy NULL-project path claim never matches anyone's lookup", () => {
    const a = agent('a', X);
    a.db().prepare("UPDATE agents SET project = NULL WHERE name = 'a'").run();
    claim(agent('b', X), 'src/a.ts');
    a.db().prepare("UPDATE claims SET project = NULL WHERE target_key = 'src/a.ts'").run();
    expect(whoOwns(agent('c', X), target('src/a.ts')).owners).toEqual([]);
  });
});
