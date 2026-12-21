import { afterEach, describe, expect, it } from 'vitest';

import type { HubContext } from '../context';
import { DELIVERY_LEVELS, RegisterInput, newSessionId, type DeliveryLevel, type SessionId } from '../schemas';
import { sharedHub } from '../testContext';
import { HOOK_SEEN_THROTTLE_MS, WAITER_FRESH_MS, deliveryLevel, noteHookRan, refreshDelivery } from './delivery';
import { registerAgent } from './register';

describe('deliveryLevel', () => {
  const cases: [DeliveryLevel, boolean, boolean, DeliveryLevel][] = [
    ['idle-wake', false, false, 'pull'],
    ['idle-wake', false, true, 'pull'], // a waiter without hooks proves nothing
    ['idle-wake', true, false, 'turn-end'],
    ['idle-wake', true, true, 'idle-wake'],
    ['turn-end', true, true, 'turn-end'], // capped by the version
    ['in-turn', true, false, 'in-turn'],
    ['pull', true, true, 'pull'],
  ];
  it.each(cases)('capability %s, hooks ran %s, waiter live %s → %s', (capability, hooksRan, waiterLive, expected) => {
    expect(deliveryLevel({ capability, hooksRan, waiterLive })).toBe(expected);
  });

  it('is never above the capability', () => {
    for (const capability of DELIVERY_LEVELS)
      for (const hooksRan of [false, true])
        for (const waiterLive of [false, true]) {
          const level = deliveryLevel({ capability, hooksRan, waiterLive });
          expect(DELIVERY_LEVELS.indexOf(level)).toBeLessThanOrEqual(DELIVERY_LEVELS.indexOf(capability));
        }
  });
});

describe('refreshDelivery', () => {
  let hub = sharedHub();
  const dead = new Set<number>();
  afterEach(() => {
    hub.cleanup();
    hub = sharedHub();
    dead.clear();
  });

  /** An agent plus two more connections to the same file: its hook process and its waiter process. */
  function setup() {
    const isPidAlive = (p: number) => !dead.has(p);
    const agent = hub.agent({ isPidAlive });
    const id = registerAgent(agent, RegisterInput.parse({ name: 'a', task: 't' })).agent.session_id;
    return { agent, id, hook: hub.agent({ isPidAlive }), waiter: hub.agent({ isPidAlive }) };
  }
  const stored = (ctx: HubContext, id: SessionId) => ctx.db().prepare('SELECT delivery FROM agents WHERE session_id = ?').get(id);
  const hookRan = (ctx: HubContext, id: SessionId) =>
    ctx.db().prepare('UPDATE agents SET hook_seen_at = :now WHERE session_id = :id').run({ now: ctx.now(), id });
  const waiterUp = (ctx: HubContext, id: SessionId, pid = 6001) =>
    ctx.db().prepare('UPDATE agents SET waiter_pid = :pid, waiter_seen_at = :now WHERE session_id = :id').run({ pid, now: ctx.now(), id });

  it('stays pull until a hook has run', () => {
    const { id, hook } = setup();
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('pull');
    hookRan(hook, id);
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('turn-end');
    expect(stored(hook, id)).toEqual({ delivery: 'turn-end' });
  });

  it('two processes writing in either order never leave a lowered value: a hook never lowers idle-wake while a waiter is live', () => {
    for (const order of [['waiter', 'hook'], ['hook', 'waiter']] as const) {
      const s = setup();
      hookRan(s.hook, s.id);
      waiterUp(s.waiter, s.id);
      for (const who of order) refreshDelivery(who === 'hook' ? s.hook : s.waiter, s.id, 'idle-wake');
      expect(stored(s.agent, s.id)).toEqual({ delivery: 'idle-wake' });
      expect(refreshDelivery(s.hook, s.id, 'idle-wake')).toBe('idle-wake');
      hub.cleanup();
      hub = sharedHub();
    }
  });

  it('a waiter stops counting when its pid dies or it goes quiet for 2 minutes', () => {
    const { id, hook, waiter } = setup();
    hookRan(hook, id);
    waiterUp(waiter, id, 6001);
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('idle-wake');
    hub.clock.advance(WAITER_FRESH_MS);
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('turn-end');
    waiterUp(waiter, id, 6001);
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('idle-wake');
    dead.add(6001);
    expect(refreshDelivery(hook, id, 'idle-wake')).toBe('turn-end');
  });

  it('an unchanged level takes no lock: it answers while another process holds the write lock', () => {
    const { id, hook, waiter } = setup();
    hookRan(hook, id);
    refreshDelivery(hook, id, 'turn-end');
    waiter.db().exec('BEGIN IMMEDIATE');
    try {
      const t0 = Date.now();
      expect(refreshDelivery(hook, id, 'turn-end')).toBe('turn-end');
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      waiter.db().exec('ROLLBACK');
    }
  });

  it('an unknown session → null, nothing written', () => {
    const { hook } = setup();
    expect(refreshDelivery(hook, newSessionId(), 'turn-end')).toBeNull();
  });

  it('noteHookRan stamps at most once per throttle window, and raises the level on the first run', () => {
    const { id, hook } = setup();
    const seen = () => hook.db().prepare('SELECT hook_seen_at AS t FROM agents WHERE session_id = ?').get(id);
    expect(noteHookRan(hook, id, 'turn-end')).toBe(true);
    expect(stored(hook, id)).toEqual({ delivery: 'turn-end' });
    const first = hub.clock.t;
    hub.clock.advance(HOOK_SEEN_THROTTLE_MS - 1);
    expect(noteHookRan(hook, id, 'turn-end')).toBe(false);
    expect(seen()).toEqual({ t: first });
    hub.clock.advance(1);
    expect(noteHookRan(hook, id, 'turn-end')).toBe(true);
    expect(seen()).toEqual({ t: hub.clock.t });
  });

  it('noteHookRan on an unknown session writes nothing', () => {
    const { hook } = setup();
    expect(noteHookRan(hook, newSessionId(), 'turn-end')).toBe(false);
  });
});
