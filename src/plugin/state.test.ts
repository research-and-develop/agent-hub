import { describe, expect, it } from 'vitest';

import { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { AbsolutePath, MessageSeq, PromptId } from '../core/schemas';
import { change, newState, target, type Change, type SessionState } from './state';

const ROOT = OpenCodeSessionId.parse('ses_root');
const KID = OpenCodeSessionId.parse('ses_kid');
const FOLDER = AbsolutePath.parse('/work/a');
const OTHER = AbsolutePath.parse('/work/b');
const [T1, T2] = [PromptId.parse('t1'), PromptId.parse('t2')];
const seq = (n: number) => MessageSeq.parse(n);

const fresh = newState(FOLDER);
const STATES = {
  fresh,
  /** Open in a window; no turn since. */
  open: { ...fresh, windows: ['w1'], opened: true, start: 'resume', floor: seq(7) },
  /** In its first turn, held, with a subagent, and nobody looks at it. */
  working: { ...fresh, busy: [ROOT, KID], turn: T1, held: true, opened: true },
  /** Done, open in two windows. */
  done: { ...fresh, windows: ['w1', 'w2'], turn: T1, lastEnd: 'normal', opened: true },
  /** Another process has it, a revert is staged, and its last turn was interrupted. */
  odd: { ...fresh, windows: ['w1'], turn: T1, lastEnd: 'other', opened: true, start: 'compact', reverted: true, elsewhere: true },
} satisfies Record<string, SessionState>;
type Name = keyof typeof STATES;

const CHANGES = {
  'a window opens it': { type: 'watched', window: 'w1' },
  'a window closes it': { type: 'unwatched', window: 'w1' },
  'it executes': { type: 'executing', session: ROOT },
  'a subagent executes': { type: 'executing', session: KID },
  'its turn ends': { type: 'ended', session: ROOT, how: 'normal' },
  'its turn is interrupted': { type: 'ended', session: ROOT, how: 'other' },
  'a subagent ends': { type: 'ended', session: KID, how: 'other' },
  'a first step': { type: 'step', first: true, turn: T2 },
  'a later step': { type: 'step', first: false, turn: T2 },
  'a hold': { type: 'held' },
  'a process opens it': { type: 'opened', start: 'new', floor: seq(3) },
  'an orientation is given': { type: 'oriented', start: 'compact' },
  'a compaction': { type: 'compacted' },
  'a move': { type: 'moved', folder: OTHER },
  'a revert is staged': { type: 'reverted', staged: true },
  'a revert is over': { type: 'reverted', staged: false },
  'another process has it': { type: 'elsewhere' },
} satisfies Record<string, Change>;

/** What each change changes in each state; a state that isn't named stays the same object. */
const EXPECTED: Record<keyof typeof CHANGES, Partial<Record<Name, Partial<SessionState>>>> = {
  'a window opens it': { fresh: { windows: ['w1'] }, working: { windows: ['w1'] } },
  'a window closes it': { open: { windows: [] }, done: { windows: ['w2'] }, odd: { windows: [] } },
  'it executes': { fresh: { busy: [ROOT] }, open: { busy: [ROOT] }, done: { busy: [ROOT] }, odd: { busy: [ROOT], elsewhere: false } },
  'a subagent executes': { fresh: { busy: [KID] }, open: { busy: [KID] }, done: { busy: [KID] }, odd: { busy: [KID] } },
  'its turn ends': { fresh: { lastEnd: 'normal' }, open: { lastEnd: 'normal' }, working: { busy: [KID], lastEnd: 'normal' }, odd: { lastEnd: 'normal' } },
  'its turn is interrupted': { fresh: { lastEnd: 'other' }, open: { lastEnd: 'other' }, working: { busy: [KID], lastEnd: 'other' }, done: { lastEnd: 'other' } },
  'a subagent ends': { working: { busy: [ROOT] } },
  'a first step': {
    fresh: { busy: [ROOT], turn: T2 },
    open: { busy: [ROOT], turn: T2, floor: null },
    working: { turn: T2, held: false },
    done: { busy: [ROOT], turn: T2 },
    odd: { busy: [ROOT], turn: T2, elsewhere: false },
  },
  // Without a turn it is one that goes on after a restart of OpenCode.
  'a later step': { fresh: { busy: [ROOT], turn: T2 }, open: { busy: [ROOT], turn: T2, floor: null }, done: { busy: [ROOT] }, odd: { busy: [ROOT], elsewhere: false } },
  'a hold': { fresh: { held: true }, open: { held: true }, done: { held: true }, odd: { held: true } },
  // Only the first process knows what was there before.
  'a process opens it': { fresh: { opened: true, start: 'new', floor: seq(3) } },
  'an orientation is given': { odd: { start: null } },
  'a compaction': { fresh: { start: 'compact' }, open: { start: 'compact' }, working: { start: 'compact' }, done: { start: 'compact' } },
  'a move': { fresh: { folder: OTHER }, open: { folder: OTHER }, working: { folder: OTHER }, done: { folder: OTHER }, odd: { folder: OTHER } },
  'a revert is staged': { fresh: { reverted: true }, open: { reverted: true }, working: { reverted: true }, done: { reverted: true } },
  'a revert is over': { odd: { reverted: false } },
  'another process has it': { fresh: { elsewhere: true }, open: { elsewhere: true }, working: { elsewhere: true }, done: { elsewhere: true } },
};

describe('change', () => {
  const pairs = Object.keys(CHANGES).flatMap((c) => Object.keys(STATES).map((s) => [c as keyof typeof CHANGES, s as Name] as const));
  it.each(pairs)('%s, when %s', (c, s) => {
    const expected = EXPECTED[c][s];
    const after = change(STATES[s], ROOT, CHANGES[c]);
    if (expected) expect(after).toEqual({ ...STATES[s], ...expected });
    else expect(after).toBe(STATES[s]);
  });

  it('opened during its first turn: an orientation is due, and no floor', () => {
    expect(change({ ...fresh, turn: T1 }, ROOT, CHANGES['a process opens it'])).toMatchObject({ start: 'new', floor: null });
  });
  it('compacted before its process answered: that stays what the orientation is for', () => {
    expect(change({ ...fresh, start: 'compact' }, ROOT, CHANGES['a process opens it'])).toMatchObject({ start: 'compact', opened: true });
  });
  it('opened in a window again, it may ask once more who holds it', () => {
    expect(change({ ...STATES.odd, windows: [] }, ROOT, CHANGES['a window opens it'])).toMatchObject({ elsewhere: false });
  });
});

describe('target', () => {
  const on = { loaded: true, wake: true };
  const { done, open } = STATES;
  it.each<[string, SessionState, { loaded: boolean; wake: boolean }, ReturnType<typeof target>]>([
    ['neither open nor working', fresh, on, { child: false, wait: null }],
    ['open, without a turn: waits as a held one, for later messages only', open, on, { child: true, wait: { held: true, floor: seq(7) } }],
    ['open and done', done, on, { child: true, wait: { held: false, turn: T1 } }],
    ['open and done, after a held turn', { ...done, held: true }, on, { child: true, wait: { held: true, turn: T1 } }],
    ['open and done, a subagent still works', { ...done, busy: [KID] }, on, { child: true, wait: { held: false, turn: T1 } }],
    ['open and executing', { ...done, busy: [ROOT] }, on, { child: true, wait: null }],
    ['working in no window', STATES.working, on, { child: true, wait: null }],
    ['only a subagent works, in no window', { ...STATES.working, busy: [KID] }, on, { child: true, wait: null }],
    ['its process did not open it yet', { ...done, opened: false }, on, { child: true, wait: null }],
    ['after an interrupt', { ...done, lastEnd: 'other' }, on, { child: true, wait: null }],
    ['with a revert staged', { ...done, reverted: true }, on, { child: true, wait: null }],
    ['another process holds it', { ...done, elsewhere: true }, on, { child: true, wait: null }],
    ['waking is off', done, { loaded: true, wake: false }, { child: true, wait: null }],
    ['the plugin isn’t loaded in its folder', { ...done, busy: [KID] }, { loaded: false, wake: false }, { child: false, wait: null }],
  ])('%s', (_name, state, how, expected) => expect(target(state, ROOT, how)).toEqual(expected));
});
