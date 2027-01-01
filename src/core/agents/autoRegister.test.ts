/**
 * J1: MCP sessions join under a default name (`<folder>-<n>`) unless
 * AGENT_HUB_NAME names them or AGENT_HUB_AUTO_REGISTER=0 opts out.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { HubContext } from '../context';
import type { HubError } from '../errors';
import { sendMessage } from '../messages/send';
import { EpochMs, HarnessVersion, Pid, RegisterInput, SendMessageInput, type SessionId } from '../schemas';
import { requireSession, startSession } from '../session';
import { sharedHub, type TestContextOptions } from '../testContext';
import { RECENTLY_ENDED_MS, findSessionByHarness } from './harness';
import { heartbeat } from './heartbeat';
import { endSession } from './liveness';
import { getAgent } from './queries';
import { registerAgent } from './register';
import { AUTO_TASK } from './task';

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

const X = 'D:\\dev\\x';
const isPidAlive = (p: number) => !dead.has(p);
type Opts = Omit<TestContextOptions, 'dbPath' | 'clock'>;
type Server = ReturnType<typeof hub.agent>;

/** An MCP server process (default names on) in repo X unless `opts` says otherwise. */
function server(opts: Opts = {}, claude: Pid | null = null): Server {
  const ctx = hub.agent({ isPidAlive, project: X, defaultNames: true, ...opts });
  if (claude !== null) {
    ctx.session.clientKind = 'claude-code';
    ctx.session.harness = { kind: 'claude-code', pid: claude, version: HarnessVersion.parse('2.1.353') };
  }
  return ctx;
}
const sid = (ctx: HubContext): SessionId => {
  if (!ctx.session.id) throw new Error('not registered');
  return ctx.session.id;
};
const me = (ctx: HubContext) => getAgent(ctx.db(), sid(ctx));
const joined = (opts: Opts = {}, claude: Pid | null = null) => {
  const ctx = server(opts, claude);
  startSession(ctx);
  return ctx;
};
const end = (ctx: HubContext) => endSession(ctx.db(), sid(ctx), EpochMs.parse(hub.clock.t));
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as HubError).code;
  }
  return 'no error';
};

describe('joining under a default name', () => {
  it('at start: <repo>-1 with name_auto = 1 and the placeholder task', () => {
    expect(me(joined())).toMatchObject({ name: 'x-1', name_auto: true, task: AUTO_TASK, project: expect.any(String) as string });
  });

  it('its name is refused to others without quoting the placeholder as its task', () => {
    joined();
    expect(() => registerAgent(server(), RegisterInput.parse({ name: 'x-1', task: 't' }))).toThrow(/belongs to a live [\w-]+ session \(seen \d+s ago\)\. Pick another name\./);
  });

  it('on the lazy path when the start did not join', () => {
    const ctx = server();
    expect(requireSession(ctx)).toMatchObject({ name: 'x-1', name_auto: true });
  });

  it('two servers back to back get distinct names; a folder outside a repo uses its own name', () => {
    expect([joined(), joined(), joined({ project: null, cwd: 'C:\\Users\\me\\scratch' })].map((c) => me(c)?.name)).toEqual(['x-1', 'x-2', 'scratch-1']);
  });

  it('the lowest free n skips names ended less than 3 minutes ago, then reuses them', () => {
    const a = joined();
    joined(); // x-2
    end(a);
    expect(me(joined())?.name).toBe('x-3');
    hub.clock.advance(RECENTLY_ENDED_MS + 1);
    expect(me(joined())?.name).toBe('x-1');
  });

  it('a server restarted inside the same Claude process gets its old name back at once', () => {
    const old = joined({}, Pid.parse(777));
    joined(); // x-2, another process
    dead.add(old.pid);
    expect(me(joined({}, Pid.parse(777)))).toMatchObject({ name: 'x-1', harness_pid: 777 });
  });

  it('AGENT_HUB_NAME wins: an explicit name (name_auto = 0), also with AGENT_HUB_AUTO_REGISTER=0', () => {
    expect(me(joined({ env: { AGENT_HUB_NAME: 'api' } }))).toMatchObject({ name: 'api', name_auto: false });
    expect(me(joined({ env: { AGENT_HUB_NAME: 'web', AGENT_HUB_AUTO_REGISTER: '0' } }))).toMatchObject({ name: 'web', name_auto: false });
  });

  it('an explicit AGENT_HUB_NAME that is taken gets CONFLICT as before', () => {
    joined({ env: { AGENT_HUB_NAME: 'api' } });
    expect(code(() => requireSession(server({ env: { AGENT_HUB_NAME: 'api' } })))).toBe('CONFLICT');
  });

  it('hub_register renames an auto-named session and makes the name explicit', () => {
    const ctx = joined();
    const r = registerAgent(ctx, RegisterInput.parse({ name: 'api', task: 'the API' }));
    expect(r).toMatchObject({ renamed: true, agent: { session_id: sid(ctx), name: 'api', name_auto: false, task: 'the API' } });
  });

  it('a default name inherits no questions from an ended holder of the same name', () => {
    const a = joined();
    const asker = joined({ env: { AGENT_HUB_NAME: 'asker' } });
    sendMessage(asker, SendMessageInput.parse({ to: 'x-1', kind: 'question', body: 'Yours?' }));
    end(a);
    hub.clock.advance(RECENTLY_ENDED_MS + 1);
    const b = joined();
    expect(me(b)?.name).toBe('x-1');
    expect(b.db().prepare('SELECT count(*) AS n FROM messages WHERE to_session = ?').get(sid(b))).toEqual({ n: 0 });
  });
});

describe('reviving a swept session', () => {
  it('a default-named one comes back under its own name and stays auto', () => {
    const ctx = joined();
    const id = sid(ctx);
    end(ctx);
    expect(requireSession(ctx)).toMatchObject({ session_id: id, name: 'x-1', name_auto: true, ended_at: null });
  });

  it('…or under a new default name when a live agent took its name meanwhile', () => {
    const ctx = joined();
    end(ctx);
    joined({ env: { AGENT_HUB_NAME: 'x-1' } });
    expect(requireSession(ctx)).toMatchObject({ session_id: sid(ctx), name: 'x-2', name_auto: true });
  });

  it('an explicit one whose name was taken gets CONFLICT as before', () => {
    const ctx = joined({ env: { AGENT_HUB_NAME: 'api' } });
    end(ctx);
    joined({ env: { AGENT_HUB_NAME: 'api' } });
    expect(code(() => requireSession(ctx))).toBe('CONFLICT');
  });
});

describe('when not to join', () => {
  it('a second server in a Claude process whose session is live makes no row', () => {
    const first = joined({}, Pid.parse(777));
    const second = joined({}, Pid.parse(777));
    expect(second.session.id).toBeNull();
    expect(second.logs.join('\n')).toContain('Another agent-hub server');
    expect(code(() => requireSession(second))).toBe('NOT_REGISTERED');
    expect(() => requireSession(second)).toThrow(/\("x-1"\)\. Call hub_register with a name/);
    expect(second.db().prepare('SELECT count(*) AS n FROM agents').get()).toEqual({ n: 1 });
    expect(findSessionByHarness(hub.agent(), 'claude-code', Pid.parse(777))?.agent.session_id).toBe(sid(first));
  });

  it('…but an explicit name still registers it, unlinked, as before', () => {
    joined({}, Pid.parse(777));
    const second = server({}, Pid.parse(777));
    expect(registerAgent(second, RegisterInput.parse({ name: 'two', task: 't' })).agent).toMatchObject({ harness_pid: null, name_auto: false });
  });

  it('AGENT_HUB_AUTO_REGISTER=0 leaves the session unregistered with the usual nudge', () => {
    const ctx = joined({ env: { AGENT_HUB_AUTO_REGISTER: '0' } });
    expect(ctx.session.id).toBeNull();
    expect(() => requireSession(ctx)).toThrow(/^Call hub_register first/);
  });

  it('an unknown AGENT_HUB_AUTO_REGISTER value warns and joins', () => {
    const ctx = joined({ env: { AGENT_HUB_AUTO_REGISTER: 'maybe' } });
    expect(ctx.logs.join('\n')).toContain('AGENT_HUB_AUTO_REGISTER must be 1 or 0');
    expect(me(ctx)?.name).toBe('x-1');
  });

  it('a context without default names (the CLI, hooks) never joins', () => {
    const ctx = hub.agent({ project: X });
    expect(ctx.autoRegister).toEqual({ mode: 'off' });
    expect(code(() => requireSession(ctx))).toBe('NOT_REGISTERED');
  });

  it('the heartbeat never joins an unregistered server', () => {
    const ctx = server();
    expect(heartbeat(ctx)).toBe('unregistered');
    expect(ctx.session.id).toBeNull();
  });
});
