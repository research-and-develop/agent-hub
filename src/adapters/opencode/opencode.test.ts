import { describe, expect, it } from 'vitest';

import { HarnessVersion, SessionId } from '../../core/schemas';
import { openCodeCapability } from './capabilities';
import { OpenCodeSessionId, hubSessionId } from './sessionId';
import { ANSWERS, HookCall } from './wire';

const id = (s: string) => hubSessionId(OpenCodeSessionId.parse(s));

describe('a session’s hub id', () => {
  it('is fixed for ever: another value would make every session a new agent', () => {
    expect(id('ses_0123456789abcdefABCDEF')).toBe('04239872-b100-81e9-9630-7868d7627d93');
    expect(id('ses_1')).toBe('4459757c-6f05-8b11-a062-01db3672128f');
  });

  it('is a version 8 UUID the hub takes, and differs from session to session', () => {
    const ids = Array.from({ length: 200 }, (_, n) => id(`ses_${n}`));
    for (const one of ids) expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids.map((i) => SessionId.parse(i))).toEqual(ids);
    expect(new Set(ids).size).toBe(200);
  });

  it.each(['', 'msg_1', '0198f0aa-0000-7000-8000-000000000000', 'ses_a b'])('%j is no OpenCode session', (s) => {
    expect(OpenCodeSessionId.safeParse(s).success).toBe(false);
  });
});

describe('the level of a version', () => {
  it.each([
    ['2.7.0', 'idle-wake'],
    ['2.8.1', 'idle-wake'],
    ['2.6.9', 'pull'],
    ['1.18.33', 'pull'],
    ['local', 'pull'],
  ])('%s → %s', (version, level) => expect(openCodeCapability(HarnessVersion.parse(version))).toBe(level));
  it('unknown → pull', () => expect(openCodeCapability(null)).toBe('pull'));
});

describe('the wire', () => {
  it.each<[string, unknown, boolean]>([
    ['open', { event: 'open' }, true],
    ['a step', { event: 'step', turn: 't1' }, true],
    ['a step with an orientation due', { event: 'step', turn: 't1', start: 'compact' }, true],
    ['a step without its turn', { event: 'step' }, false],
    ['a start nobody knows', { event: 'step', turn: 't1', start: 'later' }, false],
    ['an idle that does not say whether it was held', { event: 'idle', turn: 't1' }, false],
    ['an edit in a relative folder', { event: 'edit', cwd: 'src', paths: ['a.ts'] }, false],
    ['a wait before the first turn', { event: 'wait', held: true, floor: 7 }, true],
    ['an event of a newer plugin', { event: 'dream' }, false],
  ])('%s', (_name, call, ok) => expect(HookCall.safeParse(call).success).toBe(ok));

  it('a receipt comes back as it went out', () => {
    const receipt = { ids: ['0198f0aa-0000-7000-8000-000000000000'], at: 5, heldFrom: 1, heldTo: 2 };
    const answer = ANSWERS.wait.parse(JSON.parse(JSON.stringify({ kind: 'wake', note: { text: 'a', description: 'b' }, receipt })));
    expect(answer).toMatchObject({ receipt });
  });
});
