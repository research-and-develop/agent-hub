/** A name a session had before still leads to it, until another one takes the name. */
import { afterEach, describe, expect, it } from 'vitest';

import { sendMessage } from '../messages/send';
import { waitForWake } from '../messages/wake';
import { AgentName, EpochMs, RegisterInput, SendMessageInput } from '../schemas';
import { requireSession } from '../session';
import { sharedHub } from '../testContext';
import { findByAnyName } from './formerNames';
import { RECENTLY_ENDED_MS } from './harness';
import { endSession } from './liveness';
import { registerAgent } from './register';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

type Ctx = ReturnType<typeof hub.agent>;
const register = (ctx: Ctx, name: string) => registerAgent(ctx, RegisterInput.parse({ name, task: 't' })).agent;
const agent = (name: string, project = 'D:\\dev\\x') => {
  const ctx = hub.agent({ project });
  register(ctx, name);
  return ctx;
};
const joined = () => {
  const ctx = hub.agent({ project: 'D:\\dev\\x', defaultNames: true });
  return { ctx, name: requireSession(ctx).name };
};
const end = (ctx: Ctx) => {
  if (ctx.session.id) endSession(ctx.db(), ctx.session.id, EpochMs.parse(hub.clock.t));
};
/** The name of whoever `name` leads to now, seen from a process of its own. */
const leadsTo = (name: string) => findByAnyName(hub.agent().db(), AgentName.parse(name))?.agent.name ?? null;
const send = (from: Ctx, to: string, kind = 'question') => sendMessage(from, SendMessageInput.parse({ to, kind, body: 'yours?' }));

describe('a former name', () => {
  it('leads to the session through every rename, machine-wide', () => {
    const a = agent('one');
    register(a, 'two');
    register(a, 'three');
    expect(['one', 'two', 'three'].map(leadsTo)).toEqual(['three', 'three', 'three']);
    const elsewhere = agent('asker', 'D:\\dev\\y');
    expect(send(elsewhere, 'one')).toMatchObject({ to: 'three', delivery: expect.stringMatching(/^one is called three now\. three \(in x\) /) as string });
  });

  it('a message to the present name says nothing about names', () => {
    const a = agent('one');
    register(a, 'two');
    expect(send(agent('asker'), 'two').delivery).toMatch(/^two can't be woken/);
  });

  it('belongs to whoever takes it by choice, and does not come back when that one leaves', () => {
    const a = agent('one');
    register(a, 'two');
    const b = agent('one');
    expect(leadsTo('one')).toBe('one');
    end(b);
    expect(leadsTo('one')).toBeNull();
    expect(leadsTo('two')).toBe('two');
  });

  it('is the session’s own again when it goes back to it', () => {
    const a = agent('one');
    register(a, 'two');
    register(a, 'one');
    expect(['one', 'two'].map(leadsTo)).toEqual(['one', 'one']);
  });

  it('leads nowhere once the session has ended: NOT_FOUND, as before', () => {
    const a = agent('one');
    register(a, 'two');
    end(a);
    expect(leadsTo('one')).toBeNull();
    expect(() => send(agent('asker'), 'one')).toThrow(/No live agent is named "one"/);
  });

  it('the last session to give a name up is the one it leads to', () => {
    const a = agent('one');
    register(a, 'two');
    const b = agent('one');
    register(b, 'three');
    expect(leadsTo('one')).toBe('three');
  });

  it('of a session that lost it to another while asleep leads to that other one', () => {
    const { ctx, name } = joined();
    end(ctx);
    const other = agent(name);
    expect(requireSession(ctx).name).toBe('x-2');
    expect(leadsTo('x-1')).toBe('x-1');
    end(other);
    expect(leadsTo('x-1')).toBeNull();
  });

  it('you can’t reach yourself by it', () => {
    const a = agent('one');
    register(a, 'two');
    expect(() => send(a, 'one')).toThrow(/to yourself/);
  });

  it('`hub wait --agent` finds the session by it', async () => {
    const a = agent('one');
    register(a, 'two');
    send(agent('asker'), 'two');
    await expect(waitForWake(hub.agent(), AgentName.parse('one'), { timeoutMs: 1_000 })).resolves.toMatchObject({ status: 'woken', agent: { name: 'two' } });
  });
});

describe('default names and former ones', () => {
  it('a new session never gets one that still leads elsewhere', () => {
    const { ctx, name } = joined();
    expect(name).toBe('x-1');
    register(ctx, 'api');
    expect(joined().name).toBe('x-2');
  });

  it('…it is free 3 minutes after its session ended, like any default name', () => {
    const { ctx } = joined();
    register(ctx, 'api');
    end(ctx);
    expect(joined().name).toBe('x-2');
    hub.clock.advance(RECENTLY_ENDED_MS + 1);
    expect(joined().name).toBe('x-1');
  });
});
