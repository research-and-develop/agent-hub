import { describe, expect, it } from 'vitest';

import { createLogger, parseLogLevel } from './log';

describe('logger', () => {
  it('writes one JSON object per line, filtered by level, with child names', () => {
    const lines: string[] = [];
    const log = createLogger('hub', { level: 'info', sink: (l) => lines.push(l) });
    log.debug('hidden');
    log.child('mcp').warn('shown', { tool: 'hub_status' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ level: 'warn', name: 'hub:mcp', msg: 'shown', tool: 'hub_status' });
  });

  it.each([
    [undefined, 'warn'],
    ['DEBUG', 'debug'],
    [' error ', 'error'],
    ['loud', 'warn'],
  ])('parseLogLevel(%j) → %j', (raw, level) => {
    expect(parseLogLevel(raw)).toBe(level);
  });
});
