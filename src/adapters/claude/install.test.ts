import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { isHubError } from '../../core/errors';
import {
  PLANNED_HOOKS,
  isMcpNotFound,
  plannedHooks,
  isOurHook,
  mcpAddArgs,
  mcpRemoveArgs,
  parseSettings,
  sameSettings,
  settingsFile,
  withOurHooks,
  withoutOurHooks,
} from './install';

const CMD = { node: 'C:\\Program Files\\nodejs\\node.exe', hookJs: 'D:\\tools\\agent-hub\\dist\\hook.js' };
const ours = (cli: string) => ({ type: 'command', command: CMD.node, args: [CMD.hookJs, 'claude', cli], timeout: 10 });
const bell = (cli: string) => ({ type: 'command', command: CMD.node, args: [CMD.hookJs, 'claude', cli], async: true, asyncRewake: true, timeout: 86_400 });
const doorbell = bell('doorbell');
const lint = { type: 'command', command: 'npx eslint --fix' };

/** A settings file someone already uses: permissions, a model, and their own hooks. */
const foreign = () => ({
  permissions: { allow: ['Bash(npm test)'] },
  model: 'opus',
  hooks: {
    PostToolUse: [{ matcher: 'Edit', hooks: [lint] }],
    Notification: [{ hooks: [{ type: 'command', command: 'say done' }] }],
  },
});

describe('withOurHooks', () => {
  it('into an empty file: one exec-form group per planned hook, matchers where they belong', () => {
    const { settings, added, removed } = withOurHooks({}, CMD);
    expect({ added, removed }).toEqual({ added: 7, removed: 0 });
    expect(settings).toEqual({
      hooks: {
        SessionStart: [{ hooks: [ours('session-start')] }, { hooks: [bell('start-doorbell')] }],
        UserPromptSubmit: [{ hooks: [ours('user-prompt-submit')] }],
        PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [ours('pre-tool-use')] }],
        PostToolUse: [{ matcher: '*', hooks: [ours('post-tool-use')] }],
        Stop: [{ hooks: [ours('stop')] }, { hooks: [doorbell] }],
      },
    });
  });

  it('without the doorbell: the same, minus its Stop and SessionStart groups; toggling it back is one re-install', () => {
    const off = withOurHooks({}, CMD, plannedHooks({ doorbell: false }));
    expect(off.added).toBe(5);
    expect(off.settings.hooks).toMatchObject({ SessionStart: [{ hooks: [ours('session-start')] }], Stop: [{ hooks: [ours('stop')] }] });
    expect(JSON.stringify(off.settings)).not.toContain('doorbell');
    const on = withOurHooks(off.settings, CMD, plannedHooks({ doorbell: true }));
    expect({ added: on.added, removed: on.removed }).toEqual({ added: 7, removed: 5 });
    expect(sameSettings(on.settings, withOurHooks({}, CMD).settings)).toBe(true);
    expect(withOurHooks(on.settings, CMD, plannedHooks({ doorbell: false })).removed).toBe(7);
  });

  it('re-install: no duplicates, and the result is stable (nothing to write the second time)', () => {
    const once = withOurHooks(foreign(), CMD).settings;
    const twice = withOurHooks(once, CMD);
    expect(twice.removed).toBe(7);
    expect(sameSettings(once, twice.settings)).toBe(true);
  });

  it('a new node or dist path replaces the old entries instead of adding beside them', () => {
    const old = withOurHooks({}, { node: 'C:\\old\\node.exe', hookJs: 'C:\\old\\dist\\hook.js' }).settings;
    const { settings } = withOurHooks(old, CMD);
    expect(JSON.stringify(settings)).not.toContain('old');
    expect(settings.hooks).toMatchObject({ Stop: [{ hooks: [ours('stop')] }, { hooks: [doorbell] }] });
  });

  it('foreign keys, hooks and groups are untouched; ours are appended after theirs', () => {
    const { settings } = withOurHooks(foreign(), CMD);
    expect(settings.permissions).toEqual(foreign().permissions);
    expect(settings.model).toBe('opus');
    expect(settings.hooks).toMatchObject({
      PostToolUse: [{ matcher: 'Edit', hooks: [lint] }, { matcher: '*', hooks: [ours('post-tool-use')] }],
      Notification: foreign().hooks.Notification,
    });
  });

  it('does not change its input', () => {
    const input = foreign();
    withOurHooks(input, CMD);
    expect(input).toEqual(foreign());
  });
});

describe('withoutOurHooks', () => {
  it('uninstall leaves exactly the file as it was before install', () => {
    const installed = withOurHooks(foreign(), CMD).settings;
    const { settings, removed } = withoutOurHooks(installed);
    expect(removed).toBe(7);
    expect(settings).toEqual(foreign());
  });

  it('from a file that only had ours: nothing left at all', () => {
    expect(withoutOurHooks(withOurHooks({}, CMD).settings).settings).toEqual({});
  });

  it('a group holding ours and theirs keeps theirs; containers we did not empty are kept, even empty ones', () => {
    const input = {
      hooks: {
        Stop: [{ hooks: [lint, ours('stop')] }],
        PreCompact: [],
        SubagentStop: [{ hooks: [] }],
      },
    };
    expect(withoutOurHooks(input).settings).toEqual({
      hooks: { Stop: [{ hooks: [lint] }], PreCompact: [], SubagentStop: [{ hooks: [] }] },
    });
  });

  it('nothing of ours → unchanged, nothing removed', () => {
    const { settings, removed } = withoutOurHooks(foreign());
    expect(removed).toBe(0);
    expect(settings).toEqual(foreign());
  });
});

describe('isOurHook', () => {
  it.each([
    ['exec form', ours('stop'), true],
    ['exec form, forward slashes', { type: 'command', command: 'node', args: ['D:/x/dist/hook.js', 'claude', 'stop'] }, true],
    ['shell form (a hand-written install)', { type: 'command', command: 'node "D:\\x\\dist\\hook.js" claude stop' }, true],
    ['another tool', lint, false],
    ['a hook.js of someone else', { type: 'command', command: 'node', args: ['D:/x/hook.js', 'codex'] }, false],
    ['not an object', 'hook.js claude', false],
  ])('%s → %s', (_name, entry, want) => expect(isOurHook(entry)).toBe(want));
});

describe('parseSettings', () => {
  it.each([
    [null, {}],
    ['', {}],
    ['  \n', {}],
    ['\uFEFF{"model":"opus"}', { model: 'opus' }],
  ])('%j → %j', (text, want) => expect(parseSettings(text, 'f.json')).toEqual(want));

  it.each([
    ['{"model": "opus",}', 'is not valid JSON'],
    ['[1, 2]', 'must hold a JSON object'],
    ['"text"', 'must hold a JSON object'],
    ['{"hooks": []}', "isn't in the shape Claude Code uses"],
    ['{"hooks": {"Stop": {"hooks": []}}}', "isn't in the shape Claude Code uses"],
    ['{"hooks": {"Stop": [{"command": "x"}]}}', "isn't in the shape Claude Code uses"],
  ])('refuses %j (%s), naming the file and saying nothing changed', (text, message) => {
    try {
      parseSettings(text, 'C:\\repo\\.claude\\settings.json');
      expect.unreachable();
    } catch (e) {
      expect(isHubError(e) && e.code).toBe('INVALID_INPUT');
      expect(String(e)).toContain(message);
      expect(String(e)).toContain('C:\\repo\\.claude\\settings.json');
      expect(String(e)).toContain('nothing was changed');
    }
  });
});

describe('scopes and the claude CLI', () => {
  const dirs = { projectDir: path.join('D:', 'repo'), configDir: path.join('C:', 'Users', 'me', '.claude') };
  it.each([
    ['local', path.join('D:', 'repo', '.claude', 'settings.local.json')],
    ['project', path.join('D:', 'repo', '.claude', 'settings.json')],
    ['user', path.join('C:', 'Users', 'me', '.claude', 'settings.json')],
  ] as const)('%s → %s', (scope, file) => expect(settingsFile(scope, dirs)).toBe(file));

  it('outside a repo only user scope has a file', () => {
    const none = { ...dirs, projectDir: null };
    expect([settingsFile('local', none), settingsFile('project', none), settingsFile('user', none)]).toEqual([null, null, dirs.configDir + path.sep + 'settings.json']);
  });

  it('mcp add/remove arguments', () => {
    expect(mcpAddArgs('project', CMD.node, 'D:\\x\\mcp.js')).toEqual(['mcp', 'add', '--scope', 'project', 'agent-hub', '--', CMD.node, 'D:\\x\\mcp.js']);
    expect(mcpRemoveArgs('user')).toEqual(['mcp', 'remove', '--scope', 'user', 'agent-hub']);
  });

  it('"not there" from claude mcp remove (2.1.353 wording) is recognised', () => {
    expect(isMcpNotFound('No MCP server named "agent-hub" in local scope')).toBe(true);
    expect(isMcpNotFound('Error: permission denied')).toBe(false);
  });

  it('the planned hooks cover every event the adapter handles', () => {
    expect(PLANNED_HOOKS.map((h) => h.cli).sort()).toEqual(['doorbell', 'post-tool-use', 'pre-tool-use', 'session-start', 'start-doorbell', 'stop', 'user-prompt-submit']);
  });
});
