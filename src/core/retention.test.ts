import { describe, expect, it } from 'vitest';

import { DEFAULT_RETENTION_DAYS, retentionFromEnv } from './retention';

describe('retentionFromEnv', () => {
  it.each([
    [undefined, 30, false],
    ['', 30, false],
    ['7', 7, false],
    [' 90 ', 90, false],
    ['0', DEFAULT_RETENTION_DAYS, true],
    ['-1', DEFAULT_RETENTION_DAYS, true],
    ['abc', DEFAULT_RETENTION_DAYS, true],
    ['1.5', DEFAULT_RETENTION_DAYS, true],
    ['99999999999999999999', DEFAULT_RETENTION_DAYS, true],
  ])('%j → %i days (warning: %s)', (raw, days, warns) => {
    const r = retentionFromEnv(raw === undefined ? {} : { AGENT_HUB_RETENTION_DAYS: raw });
    expect(r.days).toBe(days);
    expect(r.warning !== null).toBe(warns);
    if (warns) expect(r.warning).toContain('AGENT_HUB_RETENTION_DAYS');
  });
});
