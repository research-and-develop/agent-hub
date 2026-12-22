/** P3: the listing groups by project; other projects' agents are one line each. */
import { afterEach, describe, expect, it } from 'vitest';

import { ClaimInput, RegisterInput } from '../schemas';
import { claimTarget } from '../claims/claim';
import type { HubContext } from '../context';
import { sharedHub } from '../testContext';
import { NO_PROJECT, OTHER_TASK_MAX, listAgents } from './list';
import { registerAgent } from './register';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string, project: string | null, task = `${name}'s task`): HubContext {
  const ctx = hub.agent({ project });
  registerAgent(ctx, RegisterInput.parse({ name, task }));
  return ctx;
}

describe('listAgents, grouped by project', () => {
  it("scope all: this project's agents in full, then the others one line each, by project then name", () => {
    const me = agent('me', 'D:\\dev\\hub');
    claimTarget(me, ClaimInput.parse({ target: 'src/a.ts', reason: 'r' }));
    agent('mate', 'D:\\dev\\hub');
    agent('zed', 'D:\\dev\\alpha', 'z'.repeat(150));
    agent('amy', 'D:\\dev\\beta');
    agent('loner', null);
    const listing = listAgents(me);
    expect(listing.project?.toLowerCase()).toBe('hub');
    expect(listing.agents.map((a) => [a.name, a.claims, a.you])).toEqual([
      ['mate', [], false],
      ['me', ['src/a.ts'], true],
    ]);
    expect(listing.otherProjects).toEqual([
      `loner — ${NO_PROJECT} — loner's task`,
      `zed — alpha — ${'z'.repeat(OTHER_TASK_MAX - 1)}…`,
      "amy — beta — amy's task",
    ]);
  });

  it('scope project: this project only', () => {
    const me = agent('me', 'D:\\dev\\hub');
    agent('other', 'D:\\dev\\alpha');
    const listing = listAgents(me, 'project');
    expect(listing.agents.map((a) => a.name)).toEqual(['me']);
    expect(listing.otherProjects).toBeUndefined();
  });

  it('a caller outside any repo has no "this project" group; everyone, itself included, is one line', () => {
    const me = agent('me', null);
    agent('a', 'D:\\dev\\alpha');
    const listing = listAgents(me);
    expect(listing.project).toBeNull();
    expect(listing.agents).toEqual([]);
    expect(listing.otherProjects).toEqual([`me (you) — ${NO_PROJECT} — me's task`, "a — alpha — a's task"]);
  });
});
