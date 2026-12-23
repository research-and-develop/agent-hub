import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { HarnessVersion, Pid } from '../../core/schemas';
import { claudeHarnessPid } from './harnessPid';
import { parseVersion } from '../shared/version';
import { claudeCapability } from './capabilities';

const CLAUDE = Pid.parse(100);
const OTHER = Pid.parse(200);

describe('claudeHarnessPid', () => {
  it.each([
    ['CLAUDE_PID wins over ppid', { CLAUDE_PID: '100' }, OTHER, CLAUDE],
    ['no CLAUDE_PID: ppid', {}, CLAUDE, CLAUDE],
    ['blank CLAUDE_PID: ppid', { CLAUDE_PID: '  ' }, CLAUDE, CLAUDE],
    ['non-numeric CLAUDE_PID: ppid', { CLAUDE_PID: '12abc' }, CLAUDE, CLAUDE],
    ['zero CLAUDE_PID: ppid', { CLAUDE_PID: '0' }, CLAUDE, CLAUDE],
    ['nothing at all', {}, null, null],
  ])('%s', (_name, env, ppid, expected) => {
    expect(claudeHarnessPid(env, ppid)).toBe(expected);
  });

  // Every process type F0 probed resolves to claude.exe, replayed from the recording.
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', '2.1.352');
  const recorded = JSON.parse(readFileSync(path.join(dir, 'processes.json'), 'utf8')) as Record<string, unknown>;
  const processes = Object.entries(recorded).filter(
    (e): e is [string, { CLAUDE_PID_set: boolean; ppid_is_claude_exe: boolean }] => typeof e[1] === 'object' && e[1] !== null,
  );
  it.each(processes)('recorded 2.1.352 %s → claude.exe', (_name, p) => {
    const env = p.CLAUDE_PID_set ? { CLAUDE_PID: String(CLAUDE) } : {};
    expect(claudeHarnessPid(env, p.ppid_is_claude_exe ? CLAUDE : OTHER)).toBe(CLAUDE);
  });
});

describe('claudeCapability', () => {
  it.each([
    ['2.1.352', 'turn-end'],
    ['2.1.352-beta.1', 'turn-end'],
    ['2.1.353', 'idle-wake'],
    ['2.1.353-beta.1', 'idle-wake'],
    ['2.2.0', 'idle-wake'],
    ['3.0.0', 'idle-wake'],
    ['2.1.351', 'pull'],
    ['1.99.999', 'pull'],
    ['2.1', 'pull'],
    ['latest', 'pull'],
  ] as const)('%s → %s', (version, level) => {
    expect(claudeCapability(HarnessVersion.parse(version))).toBe(level);
  });

  it('an unknown version is pull, never a guess', () => {
    expect(claudeCapability(null)).toBe('pull');
  });

  it.each([
    ['2.1.352', [2, 1, 352]],
    ['10.20.30+build', [10, 20, 30]],
    ['v2.1.352', null],
    ['2.1.352.4', null],
  ] as const)('parseVersion(%s)', (v, expected) => {
    expect(parseVersion(v)).toEqual(expected);
  });
});
