import { describe, expect, it } from 'vitest';

import { QuestionWait } from './inputs';
import { EpochMs, IsoTimestamp, TimestampInput, duration, formatDuration, parseDurationString } from './time';

describe('parseDurationString', () => {
  it.each<[string, number | null]>([
    ['90s', 90_000],
    ['15m', 900_000],
    ['1h30m', 5_400_000],
    ['500ms', 500],
    ['1m500ms', 60_500],
    ['1d', 86_400_000],
    ['2H', 7_200_000],
    [' 15m ', 900_000],
    ['', null],
    ['15', null],
    ['1.5h', null],
    ['m', null],
    ['15 m', null],
    ['-5m', null],
    ['1m30', null],
  ])('%j → %j', (input, ms) => {
    expect(parseDurationString(input)).toBe(ms);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0ms'],
    [500, '500ms'],
    [90_000, '1m30s'],
    [5_400_000, '1h30m'],
    [86_400_001, '1d1ms'],
  ])('%j → %j', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it('round-trips through parseDurationString', () => {
    for (const ms of [1, 999, 61_001, 3_723_004, 90_061_001]) expect(parseDurationString(formatDuration(ms))).toBe(ms);
  });
});

describe('duration() codec', () => {
  it('decodes strings and numbers to the same DurationMs', () => {
    expect(QuestionWait.parse('15m')).toBe(900_000);
    expect(QuestionWait.parse(900_000)).toBe(900_000);
  });

  it('encodes back to the compact string', () => {
    expect(QuestionWait.encode(QuestionWait.parse(5_400_000))).toBe('1h30m');
  });

  it.each([
    ['10s', 'must be at least 30s'],
    ['3h', 'must be at most 2h'],
    ['soon', 'must be a duration like'],
    [1.5, 'expected int'],
  ])('rejects %j', (input, message) => {
    const result = QuestionWait.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain(message);
  });

  it('carries its bounds into the advertised description', () => {
    expect(duration({ min: 60_000, max: 3_600_000 }).meta()?.description).toContain('between 1m and 1h');
  });
});

describe('time instants', () => {
  it('EpochMs is a non-negative integer', () => {
    expect(EpochMs.safeParse(0).success).toBe(true);
    expect(EpochMs.safeParse(-1).success).toBe(false);
    expect(EpochMs.safeParse(1.5).success).toBe(false);
  });

  it('IsoTimestamp decodes ISO with an offset and refuses zone-less times', () => {
    expect(IsoTimestamp.parse('2026-10-01T12:30:00Z')).toBe(Date.UTC(2026, 9, 1, 12, 30));
    expect(IsoTimestamp.parse('2026-10-01T15:30:00+03:00')).toBe(Date.UTC(2026, 9, 1, 12, 30));
    expect(IsoTimestamp.safeParse('2026-10-01T12:30:00').success).toBe(false);
    expect(IsoTimestamp.encode(EpochMs.parse(0))).toBe('1970-01-01T00:00:00.000Z');
  });

  it('TimestampInput accepts either form', () => {
    expect(TimestampInput.parse(1_000)).toBe(1_000);
    expect(TimestampInput.parse('1970-01-01T00:00:01Z')).toBe(1_000);
  });
});
