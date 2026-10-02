import { describe, expect, it } from 'vitest';

import { deliveryState, type StalenessFacts } from './staleness';

const base: StalenessFacts = {
  kind: 'question',
  closedReason: null,
  waitUntil: 2_000,
  now: 1_000,
  senderEnded: false,
  aboutClaimReleased: null,
  commitsSince: null,
  targetPath: null,
};

describe('deliveryState', () => {
  it.each<[string, Partial<StalenessFacts>, string, string | null]>([
    ['nothing changed', {}, 'live', null],
    ['closed beats everything', { closedReason: 'withdrawn', senderEnded: true, now: 9_000 }, 'resolved', 'closed: withdrawn'],
    ['a question past its wait', { now: 2_000 }, 'expired', 'stopped waiting'],
    ['a notice never expires', { kind: 'notice', waitUntil: null, now: 9_000 }, 'live', null],
    ['expiry beats sender-gone', { now: 3_000, senderEnded: true }, 'expired', 'stopped waiting'],
    ['sender gone', { senderEnded: true }, 'sender-gone', 'nobody is waiting'],
    ['its claim was released', { aboutClaimReleased: true }, 'obsolete', 'released'],
    ['claim still held', { aboutClaimReleased: false }, 'live', null],
    ['the file changed since', { commitsSince: 4, targetPath: 'src/a.ts' }, 'changed-since', '4 commits touched src/a.ts'],
    ['one commit is singular', { commitsSince: 1, targetPath: 'src/a.ts' }, 'changed-since', '1 commit touched'],
    ['zero commits is live', { commitsSince: 0, targetPath: 'src/a.ts' }, 'live', null],
    ['obsolete beats changed-since', { aboutClaimReleased: true, commitsSince: 2 }, 'obsolete', 'released'],
  ])('%s', (_label, over, state, note) => {
    const result = deliveryState({ ...base, ...over });
    expect(result.state).toBe(state);
    if (note === null) expect(result.note).toBeNull();
    else expect(result.note).toContain(note);
  });
});
