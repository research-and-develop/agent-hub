import { describe, expect, it } from 'vitest';

import { Pid } from '../core/schemas';
import { sessionHarness } from './harness';

const proc = { env: { CLAUDE_PID: '100' }, ppid: Pid.parse(200) };

describe('sessionHarness', () => {
  it('claude-code: kind, pid by the adapter rule, version', () => {
    expect(sessionHarness('claude-code', '2.1.352', proc)).toEqual({ kind: 'claude-code', pid: 100, version: '2.1.352' });
  });

  it('a harness without a pid rule is recorded without a pid', () => {
    expect(sessionHarness('codex', '0.9.0', proc)).toEqual({ kind: 'codex', pid: null, version: '0.9.0' });
  });

  it('an unusable version is dropped, not stored', () => {
    expect(sessionHarness('claude-code', 'two\nlines', proc)?.version).toBeNull();
    expect(sessionHarness('claude-code', undefined, proc)?.version).toBeNull();
  });

  it('an unknown client is no harness', () => {
    expect(sessionHarness('other', '1.0.0', proc)).toBeNull();
  });
});
