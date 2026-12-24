/** Which hub name a session gets, and what `hub_register` may change about it. */
import { afterEach, describe, expect, it } from 'vitest';

import type { HubError } from '../errors';
import { openTestHubDb } from '../db/open';
import { seedAgent } from '../db/testSeed';
import { AgentName, EpochMs, HarnessVersion, Pid, RegisterInput, SessionTitle } from '../schemas';
import { requireSession, startSession } from '../session';
import { sharedHub } from '../testContext';
import { endSession } from './liveness';
import { freeName, nameFromTitle } from './names';
import { getAgent } from './queries';
import { registerAgent } from './register';
import { syncTitle } from './title';

describe('nameFromTitle', () => {
  it.each([
    ['agent-hub-1224', 'agent-hub-1224'],
    ['My_Window', 'my_window'],
    ['1224', '1224'],
    ['Fix the login bug!', 'fix-the-login-bug'],
    ['feature/login (Branch)', 'feature-login-branch'],
    ['Други Name 2', 'name-2'],
    ['x'.repeat(60), 'x'.repeat(48)],
    [`${'x'.repeat(47)} yy`, 'x'.repeat(47)],
    ['Преглед на фактури', null],
    ['Проект 5', null],
    ['😀', null],
  ])('%j → %j', (title, name) => {
    expect(nameFromTitle(SessionTitle.parse(title))).toBe(name);
  });
});

describe('freeName', () => {
  const name = (s: string) => AgentName.parse(s);
  it('counts up from 2 past live holders; an ended one is free, and so is the caller’s own', () => {
    const db = openTestHubDb();
    expect(freeName(db, name('api'), null)).toBe('api');
    const first = seedAgent(db, { name: 'api' });
    seedAgent(db, { name: 'api-2' });
    seedAgent(db, { name: 'api-3', endedAt: 5_000 });
    expect(freeName(db, name('api'), null)).toBe('api-3');
    expect(freeName(db, name('api'), first)).toBe('api');
  });

  it('a long name is cut so the number fits, without a separator left over', () => {
    const db = openTestHubDb();
    const long = `${'x'.repeat(45)}-yy`;
    seedAgent(db, { name: long });
    expect(freeName(db, name(long), null)).toBe(`${'x'.repeat(45)}-2`);
  });
});

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function session(env: NodeJS.ProcessEnv = {}, claude = 701) {
  const ctx = hub.agent({ project: 'D:\\dev\\x', defaultNames: true, env });
  ctx.session.harness = { kind: 'claude-code', pid: Pid.parse(claude), version: HarnessVersion.parse('2.1.358') };
  startSession(ctx);
  const row = () => {
    const agent = ctx.session.id && getAgent(ctx.db(), ctx.session.id);
    if (!agent) throw new Error('not joined');
    return agent;
  };
  return {
    ctx,
    row,
    title: (t: string) => syncTitle(ctx, row(), SessionTitle.parse(t), true),
    register: (name: string, task = 'new task') => registerAgent(ctx, RegisterInput.parse({ name, task })),
    end: () => endSession(ctx.db(), row().session_id, EpochMs.parse(hub.clock.t)),
  };
}
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as HubError).code;
  }
  return 'no error';
};

describe('hub_register in a session the user named', () => {
  it('named in its harness: the name stays, the task is recorded', () => {
    const s = session();
    s.title('My Window');
    expect(s.register('billing')).toMatchObject({ kept: true, renamed: false, agent: { name: 'my-window', task: 'new task', name_from: 'harness', title: 'My Window' } });
  });

  it('asking for that very name is no refusal', () => {
    const s = session();
    s.title('My Window');
    expect(s.register('my-window')).toMatchObject({ kept: false, agent: { name: 'my-window', name_from: 'harness' } });
  });

  it('named by AGENT_HUB_NAME: the same', () => {
    const s = session({ AGENT_HUB_NAME: 'api' });
    expect(s.register('billing')).toMatchObject({ kept: true, agent: { name: 'api', task: 'new task', name_from: 'env' } });
  });

  it('…but when that name was taken at the start, the agent can still join under its own', () => {
    session({ AGENT_HUB_NAME: 'api' });
    const second = hub.agent({ project: 'D:\\dev\\x', env: { AGENT_HUB_NAME: 'api' } });
    startSession(second);
    expect(second.session.id).toBeNull();
    expect(registerAgent(second, RegisterInput.parse({ name: 'billing', task: 't' }))).toMatchObject({ kept: false, agent: { name: 'billing', name_from: 'agent' } });
  });

  it('a name the agent picked itself, it can change', () => {
    const s = session();
    s.register('billing');
    expect(s.register('invoices')).toMatchObject({ kept: false, renamed: true, agent: { name: 'invoices', name_from: 'agent' } });
  });
});

describe('a session that comes back when its name was taken', () => {
  it('named in its harness: the next number, never CONFLICT, and it stays the user’s', () => {
    const [s, other] = [session(), session({}, 702)];
    s.title('api');
    s.end();
    other.register('api');
    expect(requireSession(s.ctx)).toMatchObject({ name: 'api-2', name_from: 'harness', title: 'api' });
    expect(s.register('billing')).toMatchObject({ kept: true, agent: { name: 'api-2' } });
  });

  it('named by AGENT_HUB_NAME: CONFLICT as before, and another name is accepted', () => {
    const [s, other] = [session({ AGENT_HUB_NAME: 'api' }), session({}, 702)];
    s.end();
    other.register('api');
    expect(code(() => requireSession(s.ctx))).toBe('CONFLICT');
    expect(s.register('billing')).toMatchObject({ kept: false, agent: { name: 'billing', name_from: 'agent', ended_at: null } });
  });

  it('picked by its agent: CONFLICT as before', () => {
    const [s, other] = [session(), session({}, 702)];
    s.register('api');
    s.end();
    other.register('api');
    expect(code(() => requireSession(s.ctx))).toBe('CONFLICT');
  });

  it('under its own name, all it knew about the name is kept', () => {
    const s = session();
    s.title('My Window');
    s.end();
    expect(requireSession(s.ctx)).toMatchObject({ name: 'my-window', name_auto: false, name_from: 'harness', title: 'My Window' });
  });
});
