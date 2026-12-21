/**
 * Sessions linked to their harness process: one live row per Claude pid,
 * restarts, two servers in one harness, sleep, crashes, and the read-only
 * lookup hooks use. Each context is one process (`sharedHub`).
 */
import { afterEach, describe, expect, it } from 'vitest';

import { claimTarget } from '../claims/claim';
import type { HubContext } from '../context';
import { advanceCursor, readCursor } from '../messages/cursors';
import { sendMessage } from '../messages/send';
import { ClaimInput, HarnessVersion, MessageSeq, Pid, RegisterInput, SendMessageInput, type SessionId } from '../schemas';
import { startSession } from '../session';
import { sharedHub, type TestContextOptions } from '../testContext';
import { findSessionByHarness, RECENTLY_ENDED_MS } from './harness';
import { heartbeat } from './heartbeat';
import { HEARTBEAT_INTERVAL_MS, STALE_AFTER_MS, endSession } from './liveness';
import { getAgent } from './queries';
import { registerAgent } from './register';

const CLAUDE = Pid.parse(777);
let hub = sharedHub();
const dead = new Set<number>();
const isPidAlive = (p: number) => !dead.has(p);
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

/** An MCP server process whose client handshake said Claude Code, child of `claudePid`. */
function server(claudePid: Pid | null = CLAUDE, opts: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) {
  const ctx = hub.agent({ isPidAlive, ...opts });
  ctx.session.clientKind = 'claude-code';
  ctx.session.harness = { kind: 'claude-code', pid: claudePid, version: HarnessVersion.parse('2.1.352') };
  return ctx;
}
const register = (ctx: HubContext, name: string) => registerAgent(ctx, RegisterInput.parse({ name, task: 'testing' })).agent;
const hook = () => hub.agent({ isPidAlive });
const sid = (ctx: HubContext): SessionId => {
  if (!ctx.session.id) throw new Error('not registered');
  return ctx.session.id;
};
const row = (ctx: HubContext, id: SessionId | null) => (id ? getAgent(ctx.db(), id) : null);
const live = (ctx: HubContext) =>
  ctx.db().prepare('SELECT name, harness_pid FROM agents WHERE ended_at IS NULL ORDER BY name').all().map((r) => ({ ...r }));
const snapshot = (ctx: HubContext) =>
  JSON.stringify([ctx.db().prepare('SELECT * FROM agents').all(), ctx.db().prepare('SELECT * FROM claims').all()]);

describe('linking at register', () => {
  it('two agents in two Claude processes resolve to their own sessions', () => {
    const a = register(server(Pid.parse(701)), 'a');
    const b = register(server(Pid.parse(702)), 'b');
    expect(a).toMatchObject({ harness: 'claude-code', harness_pid: 701, harness_version: '2.1.352' });
    expect(findSessionByHarness(hook(), 'claude-code', Pid.parse(701))?.agent.session_id).toBe(a.session_id);
    expect(findSessionByHarness(hook(), 'claude-code', Pid.parse(702))?.agent.session_id).toBe(b.session_id);
  });

  it('MCP restart (old server gone): one live row, the name kept, the old claims released', () => {
    const old = server();
    register(old, 'worker');
    claimTarget(old, ClaimInput.parse({ target: 'src/a.ts', reason: 'editing' }));
    dead.add(old.pid);
    const fresh = server();
    const agent = register(fresh, 'worker');
    expect(live(fresh)).toEqual([{ name: 'worker', harness_pid: CLAUDE }]);
    expect(agent.session_id).not.toBe(old.session.id);
    expect(fresh.db().prepare('SELECT count(*) AS n FROM claims WHERE released_at IS NULL').get()).toEqual({ n: 0 });
  });

  it('a holder that dies between the sweep and the transaction is ended there, without a UNIQUE error', () => {
    const old = server();
    register(old, 'old');
    let probes = 0;
    const fresh = server(CLAUDE, { isPidAlive: (p) => p !== old.pid || probes++ === 0 });
    register(fresh, 'fresh');
    expect(live(fresh)).toEqual([{ name: 'fresh', harness_pid: CLAUDE }]);
  });

  it('two live servers in one Claude process: the second stays unlinked; neither ends the other across heartbeats', () => {
    const a = server();
    const b = server();
    register(a, 'a');
    register(b, 'b');
    expect(b.session.linked).toBe(false);
    expect(b.logs.join('\n')).toMatch(/holds this harness process/);
    for (let i = 0; i < 5; i++) {
      hub.clock.advance(HEARTBEAT_INTERVAL_MS);
      expect([heartbeat(a), heartbeat(b)]).toEqual(['beat', 'beat']);
    }
    expect(live(a)).toEqual([
      { name: 'a', harness_pid: CLAUDE },
      { name: 'b', harness_pid: null },
    ]);
  });

  it('sleep revive racing a restart: the reviver goes unlinked, no UNIQUE error', () => {
    const sleeper = server();
    register(sleeper, 'sleeper');
    hub.clock.advance(STALE_AFTER_MS + 1);
    const restarted = server();
    register(restarted, 'restarted'); // its sweep ends the stale sleeper
    expect(heartbeat(sleeper)).toBe('revived');
    expect(live(sleeper)).toEqual([
      { name: 'restarted', harness_pid: CLAUDE },
      { name: 'sleeper', harness_pid: null },
    ]);
  });

  it('a reviver that gets there first keeps the link; the newcomer goes unlinked', () => {
    const sleeper = server();
    register(sleeper, 'sleeper');
    hub.clock.advance(STALE_AFTER_MS + 1);
    register(hub.agent({ isPidAlive }), 'janitor'); // someone else's sweep ends the sleeper
    expect(heartbeat(sleeper)).toBe('revived');
    register(server(), 'newcomer');
    expect(live(sleeper)).toEqual([
      { name: 'janitor', harness_pid: null },
      { name: 'newcomer', harness_pid: null },
      { name: 'sleeper', harness_pid: CLAUDE },
    ]);
  });
});

describe('linking on the heartbeat', () => {
  function twoServers() {
    const first = server();
    const second = server();
    register(first, 'first');
    register(second, 'second');
    return { first, second };
  }

  it('the unlinked server links on the beat after the old one exits', () => {
    const { first, second } = twoServers();
    endSession(first.db(), sid(first), first.now()); // its runtime's stop()
    dead.add(first.pid);
    heartbeat(second);
    expect(second.session.linked).toBe(true);
    expect(findSessionByHarness(hook(), 'claude-code', CLAUDE)?.agent.name).toBe('second');
  });

  it('…and after a crash, while the old row is dead but not yet swept', () => {
    const { first, second } = twoServers();
    dead.add(first.pid);
    expect(() => heartbeat(second)).not.toThrow();
    expect(live(second)).toEqual([{ name: 'second', harness_pid: CLAUDE }]);
  });

  it('…and when the old server dies between the sweep and the link', () => {
    const first = server();
    register(first, 'first');
    let armed = false;
    let probes = 0;
    const second = server(CLAUDE, { isPidAlive: (p) => p !== first.pid || !armed || probes++ === 0 });
    register(second, 'second');
    armed = true;
    expect(() => heartbeat(second)).not.toThrow();
    expect(live(second)).toEqual([{ name: 'second', harness_pid: CLAUDE }]);
  });
});

describe('inherited questions', () => {
  it('rewind the new session cursors to just before the oldest moved question; a NULL cursor stays NULL', () => {
    const sender = hub.agent({ isPidAlive });
    register(sender, 'sender');
    const old = server(Pid.parse(701));
    register(old, 'worker');
    sendMessage(sender, SendMessageInput.parse({ to: 'worker', kind: 'question', body: 'yours?' }));
    const seq = MessageSeq.parse((sender.db().prepare('SELECT max(rowid) AS s FROM messages').get() as { s: number }).s);
    dead.add(old.pid);

    const fresh = server(Pid.parse(702));
    const me = register(fresh, 'temp').session_id;
    expect(advanceCursor(fresh.db(), me, 'nudged_upto', MessageSeq.parse(0), MessageSeq.parse(seq + 50))).toBe(true);
    expect(registerAgent(fresh, RegisterInput.parse({ name: 'worker', task: 't' })).inherited).toBe(1);
    expect(readCursor(fresh.db(), me, 'nudged_upto')).toBe(seq - 1);
    expect(fresh.db().prepare('SELECT stop_held_upto AS c FROM agents WHERE session_id = ?').get(me)).toEqual({ c: null });
  });
});

describe('findSessionByHarness (what hooks see; never writes)', () => {
  it('fresh → live', () => {
    register(server(), 'a');
    expect(findSessionByHarness(hook(), 'claude-code', CLAUDE)?.state).toBe('live');
  });

  it('laptop sleep: stale, then swept, resolves as sleeping and ends nothing', () => {
    const a = server();
    register(a, 'a');
    claimTarget(a, ClaimInput.parse({ target: 'src/a.ts', reason: 'editing' }));
    hub.clock.advance(STALE_AFTER_MS + 1);
    const h = hook();
    const before = snapshot(h);
    expect(findSessionByHarness(h, 'claude-code', CLAUDE)?.state).toBe('sleeping');
    expect(snapshot(h)).toBe(before);

    register(hub.agent({ isPidAlive }), 'janitor'); // a sweep ends the sleeper
    expect(row(h, a.session.id)?.ended_at).not.toBeNull();
    expect(findSessionByHarness(h, 'claude-code', CLAUDE)).toMatchObject({ state: 'sleeping', agent: { name: 'a' } });
    hub.clock.advance(RECENTLY_ENDED_MS + 1);
    expect(findSessionByHarness(h, 'claude-code', CLAUDE)).toBeNull();
  });

  it('MCP crash (process gone, row still live) → unregistered', () => {
    const a = server();
    register(a, 'a');
    dead.add(a.pid);
    expect(findSessionByHarness(hook(), 'claude-code', CLAUDE)).toBeNull();
  });

  it('an unknown pid or another harness → unregistered', () => {
    register(server(), 'a');
    expect(findSessionByHarness(hook(), 'claude-code', Pid.parse(1))).toBeNull();
    expect(findSessionByHarness(hook(), 'codex', CLAUDE)).toBeNull();
  });
});

describe('startSession (MCP initialized)', () => {
  it('AGENT_HUB_NAME registers at start, linked', () => {
    const ctx = server(CLAUDE, { env: { AGENT_HUB_NAME: 'eager' } });
    startSession(ctx);
    expect(row(ctx, ctx.session.id)).toMatchObject({ name: 'eager', harness_pid: CLAUDE, kind: 'claude-code' });
  });

  it('a failure is logged and the server stays up unregistered', () => {
    register(hub.agent({ isPidAlive }), 'eager');
    const ctx = server(CLAUDE, { env: { AGENT_HUB_NAME: 'eager' } });
    expect(() => startSession(ctx)).not.toThrow();
    expect(ctx.session.id).toBeNull();
    expect(ctx.logs.join('\n')).toMatch(/could not register at start/);
  });

  it('a session registered before the handshake gets its harness link', () => {
    const ctx = server(null);
    ctx.session.harness = null;
    register(ctx, 'early');
    ctx.session.harness = { kind: 'claude-code', pid: CLAUDE, version: null };
    startSession(ctx);
    expect(row(ctx, ctx.session.id)).toMatchObject({ harness: 'claude-code', harness_pid: CLAUDE, harness_version: null });
  });

  it('without AGENT_HUB_NAME nothing registers', () => {
    const ctx = server();
    startSession(ctx);
    expect(ctx.session.id).toBeNull();
  });
});
