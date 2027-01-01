import { afterEach, describe, expect, it } from 'vitest';

import { HubError } from '../errors';
import { RegisterInput, SendMessageInput } from '../schemas';
import { requireSession } from '../session';
import { sharedHub, testHubContext } from '../testContext';
import { sendMessage } from '../messages/send';
import { heartbeat } from './heartbeat';
import { HOOKS_EXPECTED_AFTER_MS, listAgents } from './list';
import { STALE_AFTER_MS, sweepDeadSessions } from './liveness';
import { getAgent } from './queries';
import { registerAgent } from './register';

const reg = (name: string, task = 'testing') => RegisterInput.parse({ name, task });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof HubError ? e.code : 'not-a-hub-error';
  }
  return 'no-error';
};

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

describe('register', () => {
  it('records name, task, harness and git context', () => {
    const a = hub.agent();
    a.session.clientKind = 'codex';
    const { agent } = registerAgent(a, reg('Public-API', 'splitting listForApiFeed.ts'));
    expect(agent).toMatchObject({ name: 'public-api', kind: 'codex', task: 'splitting listForApiFeed.ts', branch: 'master', ended_at: null });
    expect(a.session.id).toBe(agent.session_id);
  });

  it('a live name belongs to one session; the second gets CONFLICT naming the holder', () => {
    registerAgent(hub.agent(), reg('public-api', 'first'));
    const b = hub.agent();
    expect(code(() => registerAgent(b, reg('public-api')))).toBe('CONFLICT');
    expect(() => registerAgent(b, reg('public-api'))).toThrow(/task: "first"/);
  });

  it('registering again from the same process renames / re-describes in place', () => {
    const a = hub.agent();
    const first = registerAgent(a, reg('x', 'one')).agent;
    const second = registerAgent(a, reg('y', 'two'));
    expect(second.agent.session_id).toBe(first.session_id);
    expect(second).toMatchObject({ renamed: true, agent: { name: 'y', task: 'two' } });
  });

  it('a dead holder frees its name: the newcomer inherits its open questions, not its notices', () => {
    const sender = hub.agent();
    registerAgent(sender, reg('sender'));
    const old = hub.agent({ isPidAlive: () => true });
    registerAgent(old, reg('worker'));
    sendMessage(sender, SendMessageInput.parse({ to: 'worker', kind: 'question', body: 'yours?' }));
    sendMessage(sender, SendMessageInput.parse({ to: 'worker', kind: 'notice', body: 'fyi' }));

    hub.clock.advance(STALE_AFTER_MS + 1);
    heartbeat(sender); // sender stays live; "worker" has gone quiet
    const restarted = hub.agent();
    const result = registerAgent(restarted, reg('worker'));
    expect(result.inherited).toBe(1);
    expect(result.agent.session_id).not.toBe(old.session.id);
  });
});

describe('liveness', () => {
  it('a stale heartbeat or a dead pid ends the session and releases nothing of the sweeper', () => {
    const a = hub.agent();
    registerAgent(a, reg('a'));
    const b = hub.agent({ pid: 777 });
    registerAgent(b, reg('b'));
    const c = hub.agent({ pid: 888 });
    registerAgent(c, reg('c'));

    hub.clock.advance(STALE_AFTER_MS + 1);
    heartbeat(a);
    heartbeat(c);
    const sweeper = hub.agent({ isPidAlive: (pid) => pid !== 888 });
    const ended = sweepDeadSessions(sweeper);
    expect(new Set(ended)).toEqual(new Set([b.session.id, c.session.id])); // b: stale, c: pid gone
    expect(listAgents(sweeper).agents.map((x) => x.name)).toEqual(['a']);
  });

  it('a swept process revives its own session on its next heartbeat, same id and name', () => {
    const a = hub.agent();
    const id = registerAgent(a, reg('sleepy')).agent.session_id;
    hub.clock.advance(STALE_AFTER_MS + 1);
    sweepDeadSessions(hub.agent());
    expect(getAgent(a.db(), id)?.ended_at).not.toBeNull();
    expect(heartbeat(a)).toBe('revived');
    expect(getAgent(a.db(), id)).toMatchObject({ name: 'sleepy', ended_at: null });
  });

  it('never sweeps the calling process itself', () => {
    const a = hub.agent();
    registerAgent(a, reg('me'));
    hub.clock.advance(STALE_AFTER_MS + 1);
    expect(sweepDeadSessions(a)).toEqual([]);
  });
});

describe('requireSession', () => {
  it('NOT_REGISTERED tells the agent what to call', () => {
    const ctx = testHubContext();
    expect(code(() => requireSession(ctx))).toBe('NOT_REGISTERED');
    expect(() => requireSession(ctx)).toThrow(/register/);
  });

  it('AGENT_HUB_NAME auto-registers on first use', () => {
    const ctx = testHubContext({ env: { AGENT_HUB_NAME: 'Auto-Bot' } });
    expect(requireSession(ctx)).toMatchObject({ name: 'auto-bot' });
  });

  it('an invalid AGENT_HUB_NAME is ignored with a warning', () => {
    const ctx = testHubContext({ env: { AGENT_HUB_NAME: 'has space' } });
    expect(ctx.autoRegister).toEqual({ mode: 'off' });
    expect(ctx.logs.join('\n')).toContain('AGENT_HUB_NAME');
  });
});

describe('list_agents', () => {
  it('lists live agents with their claims and marks the caller', () => {
    const a = hub.agent();
    registerAgent(a, reg('a', 'refactoring comms'));
    registerAgent(hub.agent(), reg('b'));
    expect(listAgents(a).agents).toEqual([
      expect.objectContaining({ name: 'a', task: 'refactoring comms', you: true, claims: [] }),
      expect.objectContaining({ name: 'b', you: false }),
    ]);
  });

  it('shows delivery and the last hook; flags a Claude session that acted 15+ min with no hook run', () => {
    const a = hub.agent();
    a.session.clientKind = 'claude-code';
    const id = registerAgent(a, reg('a', 'editing')).agent.session_id;
    const db = a.db();
    const age = (ms: number) => db.prepare('UPDATE agents SET started_at = :t WHERE session_id = :id').run({ t: a.now() - ms, id });
    const view = () => listAgents(a).agents[0];
    age(HOOKS_EXPECTED_AFTER_MS - 1);
    expect(view()).toMatchObject({ delivery: 'pull', lastHook: null, hooksNeverRan: false });
    age(HOOKS_EXPECTED_AFTER_MS);
    expect(view()?.hooksNeverRan).toBe(true);
    db.prepare("UPDATE agents SET hook_seen_at = :t, delivery = 'turn-end' WHERE session_id = :id").run({ t: a.now() - 120_000, id });
    expect(view()).toMatchObject({ delivery: 'turn-end', lastHook: '2m ago', hooksNeverRan: false });
  });

  it('flags a Codex session too, whatever its task: it joined by calling a tool', () => {
    const codex = hub.agent({ env: { AGENT_HUB_NAME: 'codex' } });
    codex.session.clientKind = 'codex';
    requireSession(codex);
    const age = (ms: number) => codex.db().prepare('UPDATE agents SET started_at = :t').run({ t: codex.now() - ms });
    age(HOOKS_EXPECTED_AFTER_MS - 1);
    expect(listAgents(codex).agents[0]).toMatchObject({ kind: 'codex', hooksNeverRan: false });
    age(HOOKS_EXPECTED_AFTER_MS);
    expect(listAgents(codex).agents[0]?.hooksNeverRan).toBe(true);
    codex.db().prepare('UPDATE agents SET hook_seen_at = :t').run({ t: codex.now() });
    expect(listAgents(codex).agents[0]?.hooksNeverRan).toBe(false);
  });

  it('does not flag an idle auto-registered Claude session, nor other harnesses', () => {
    const idle = hub.agent({ env: { AGENT_HUB_NAME: 'idle' } });
    idle.session.clientKind = 'claude-code';
    requireSession(idle);
    const other = hub.agent();
    other.session.clientKind = 'gemini';
    registerAgent(other, reg('other', 'editing'));
    idle.db().prepare('UPDATE agents SET started_at = started_at - :ms').run({ ms: HOOKS_EXPECTED_AFTER_MS });
    expect(listAgents(idle).agents.map((v) => [v.name, v.hooksNeverRan])).toEqual([
      ['idle', false],
      ['other', false],
    ]);
  });
});
