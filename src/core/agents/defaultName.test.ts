import { describe, expect, it } from 'vitest';

import { autoRegisterFromEnv } from '../context';
import { ProjectId } from '../schemas';
import { defaultName, defaultNameStem } from './defaultName';

describe('defaultName: <slug>-<n>', () => {
  it.each([
    ['agent-hub', 1, 'agent-hub-1'],
    ['My Project', 2, 'my-project-2'],
    ['café_app', 1, 'caf-app-1'],
    ['Проект', 1, 'agent-1'],
    ['', 3, 'agent-3'],
    ['---', 1, 'agent-1'],
    ['--lead', 1, 'lead-1'],
    ['2026-plans', 1, '2026-plans-1'],
    ['a.b..c', 1, 'a-b-c-1'],
    ['x'.repeat(60), 1, `${'x'.repeat(46)}-1`],
    ['x'.repeat(60), 123, `${'x'.repeat(44)}-123`],
    [`${'x'.repeat(45)}-yy`, 1, `${'x'.repeat(45)}-1`],
  ])('%j, n = %i → %s', (stem, n, name) => {
    const out = defaultName(stem, n);
    expect(out).toBe(name);
    expect(out.length).toBeLessThanOrEqual(48);
  });
});

describe('defaultNameStem', () => {
  it("is the repo's folder for a project, the worktree's own name never mattering", () => {
    expect(defaultNameStem(ProjectId.parse('D:\\dev\\agent-hub\\.git'), 'D:\\dev\\agent-hub-wt2\\src')).toBe('agent-hub');
  });

  it("is the cwd's folder outside a repo", () => {
    expect(defaultNameStem(null, 'C:\\Users\\me\\scratch')).toBe('scratch');
  });

  it('is empty at a drive root, so the name falls back to agent', () => {
    expect(defaultName(defaultNameStem(null, 'C:\\'), 1)).toBe('agent-1');
  });
});

describe('AGENT_HUB_AUTO_REGISTER', () => {
  it.each([
    [undefined, true, false],
    ['', true, false],
    ['1', true, false],
    ['true', true, false],
    ['ON', true, false],
    ['0', false, false],
    ['false', false, false],
    [' Off ', false, false],
    ['no', false, false],
    ['maybe', true, true],
  ])('%j → on %s (warns: %s)', (raw, on, warns) => {
    const env = raw === undefined ? {} : { AGENT_HUB_AUTO_REGISTER: raw };
    const policy = autoRegisterFromEnv(env);
    expect(policy.on).toBe(on);
    expect(policy.warning !== null).toBe(warns);
  });
});
