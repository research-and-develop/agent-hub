import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseSettings, recordedFiles, recordedNode, withOurHooks } from './install';
import { ALLOW_RULE, withAllowRule, withoutAllowRule } from './permissions';

const theirs = () => ({
  permissions: { allow: ['Bash(npm test)', 'mcp__agent-hub__hub_status'], deny: ['mcp__agent-hub__hub_send'], defaultMode: 'default' },
  model: 'opus',
});

describe('the allow rule', () => {
  it('is the form Claude Code accepts for a whole server (F0)', () => expect(ALLOW_RULE).toBe('mcp__agent-hub'));

  it.each([
    ['an empty file', {}, { permissions: { allow: [ALLOW_RULE] } }],
    ['permissions without allow', { permissions: { deny: ['x'] } }, { permissions: { deny: ['x'], allow: [ALLOW_RULE] } }],
  ])('added to %s', (_name, input, want) => expect(withAllowRule(input)).toEqual({ settings: want, allow: 'added' }));

  it("goes after the user's own rules; allow, deny and single-tool rules stay", () => {
    const { settings } = withAllowRule(theirs());
    expect(settings).toEqual({ ...theirs(), permissions: { ...theirs().permissions, allow: [...theirs().permissions.allow, ALLOW_RULE] } });
  });

  it('is added once: a second time changes nothing, wherever it stands', () => {
    const input = { permissions: { allow: [ALLOW_RULE, 'Bash(ls)'] } };
    expect(withAllowRule(input)).toEqual({ settings: input, allow: 'unchanged' });
  });

  it('removing it gives back the file as it was, and nothing at all when only ours was there', () => {
    expect(withoutAllowRule(withAllowRule(theirs()).settings)).toEqual({ settings: theirs(), allow: 'removed' });
    expect(withoutAllowRule(withAllowRule({}).settings).settings).toEqual({});
  });

  it.each([[{}], [theirs()], [{ permissions: {} }], [{ permissions: { allow: [] } }]])('nothing of ours in %j → unchanged', (input) => {
    expect(withoutAllowRule(input)).toEqual({ settings: input, allow: 'unchanged' });
  });

  it('neither changes its input', () => {
    const input = { permissions: { allow: ['a', ALLOW_RULE] } };
    withoutAllowRule(input);
    expect(input.permissions.allow).toEqual(['a', ALLOW_RULE]);
    const empty = theirs();
    withAllowRule(empty);
    expect(empty).toEqual(theirs());
  });
});

describe('parseSettings: permissions we could not edit safely', () => {
  it.each(['{"permissions": []}', '{"permissions": "all"}', '{"permissions": {"allow": "x"}}'])('refuses %s', (text) => {
    expect(() => parseSettings(text, 'f.json')).toThrow(/f\.json: "permissions" isn't in the shape Claude Code uses.*nothing was changed/);
  });
});

describe('recordedNode', () => {
  const cmd = { node: 'C:\\Program Files\\nodejs\\node.exe', hookJs: 'D:\\tools\\agent-hub\\dist\\hook.js' };
  const other = { type: 'command', command: 'C:\\other\\node.exe', args: ['D:\\x\\theirs.js'] };
  it.each([[cmd.node], ['node']])('%s, as recorded, whatever other hooks run', (node) => {
    expect(recordedNode(withOurHooks({ hooks: { SessionStart: [{ hooks: [other] }] } }, { ...cmd, node }).settings)).toBe(node);
  });

  it.each([
    ['no hooks', {}],
    ['only someone else\'s', { hooks: { Stop: [{ hooks: [other] }] } }],
    ['a shell-form command', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node D:/x/hook.js claude stop' }] }] } }],
  ])('%s: null', (_name, settings) => expect(recordedNode(settings)).toBeNull());
});

describe('recordedFiles', () => {
  const cmd = { node: path.resolve('node', 'node.exe'), hookJs: path.resolve('hub', 'dist', 'hook.js') };
  it('node and hook.js once each, from our exec-form hooks only', () => {
    const settings = withOurHooks({ hooks: { Stop: [{ hooks: [{ type: 'command', command: path.resolve('other.exe'), args: ['x'] }] }] } }, cmd).settings;
    expect(recordedFiles(settings)).toEqual([cmd.node, cmd.hookJs]);
  });
  it('a bare `node`, a shell-form hook or no hooks at all name no absolute executable', () => {
    expect(recordedFiles(withOurHooks({}, { ...cmd, node: 'node' }).settings)).toEqual([cmd.hookJs]);
    expect(recordedFiles({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node D:/x/hook.js claude stop' }] }] } })).toEqual([]);
    expect(recordedFiles({})).toEqual([]);
  });
});
