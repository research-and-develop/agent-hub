/** Our entry in config.toml: which keys, which of them change, and what would stop it from working. */
import { describe, expect, it } from 'vitest';

import { NodeCommand } from '../../core/schemas';
import { configWarnings, entryBlock, entryEdits, entryKeys, keptChoices, undoEdits } from './mcpEntry';

const MCP = 'D:\\tools\\agent-hub\\dist\\mcp.js';
const NODE = NodeCommand.parse('C:\\nodejs\\node.exe');
const keys = (current: Parameters<typeof entryKeys>[0] = null, over: { doorbell?: boolean; allow?: boolean } = {}) => entryKeys(current, { node: NODE, mcpJs: MCP, doorbell: true, allow: true, ...over });
const changed = (current: Parameters<typeof entryKeys>[0], over = {}) => entryEdits(current, keys(current, over)).map((e) => [e.keyPath, e.value]);

describe('the keys', () => {
  const VARS = ['CODEX_HOME', 'CODEX_SQLITE_HOME', 'AGENT_HUB_DB', 'AGENT_HUB_LOG_LEVEL', 'AGENT_HUB_AUTO_REGISTER', 'AGENT_HUB_RETENTION_DAYS'];
  const ALL = { command: NODE, args: [MCP], tool_timeout_sec: 150, env_vars: VARS, default_tools_approval_mode: 'approve' };
  it.each([
    ['by default', {}, ALL],
    ['--no-doorbell', { doorbell: false }, { ...ALL, args: [MCP, '--no-wake'] }],
    ['--no-allow', { allow: false }, { ...ALL, default_tools_approval_mode: null }],
  ])('%s', (_name, over, expected) => expect(keys(null, over)).toEqual(expected));

  it('written once, nothing is left to change', () => expect(changed(keys())).toEqual([]));

  it.each<[string, Record<string, unknown>, object, unknown[]]>([
    ['only the key that differs', { command: 'C:\\old\\node.exe' }, {}, [['mcp_servers.agent-hub.command', NODE]]],
    ['a variable the user added stays', { env_vars: ['MINE', ...VARS] }, {}, []],
    ['a missing variable is added behind theirs', { env_vars: ['MINE'] }, {}, [['mcp_servers.agent-hub.env_vars', ['MINE', ...VARS]]]],
    ['--no-allow takes our rule out', {}, { allow: false }, [['mcp_servers.agent-hub.default_tools_approval_mode', null]]],
    ["--no-allow leaves the user's own mode", { default_tools_approval_mode: 'prompt' }, { allow: false }, []],
    ['keys that are not ours are not looked at', { env: { A: '1' }, startup_timeout_sec: 30 }, {}, []],
  ])('%s', (_name, over, choices, edits) => expect(changed({ ...keys(), ...over }, choices)).toEqual(edits));
});

describe('taking edits back', () => {
  it('an entry that was not there goes as a whole', () => {
    expect(undoEdits(null, entryEdits(null, keys()))).toEqual([{ keyPath: 'mcp_servers.agent-hub', value: null }]);
  });
  it('an earlier one gets back what the edits changed, and nothing else', () => {
    const before = { command: 'old', args: [MCP], env: { A: '1' } };
    expect(undoEdits(before, entryEdits(before, { command: NODE, args: [MCP], tool_timeout_sec: 150 }))).toEqual([
      { keyPath: 'mcp_servers.agent-hub.command', value: 'old' },
      { keyPath: 'mcp_servers.agent-hub.tool_timeout_sec', value: null },
    ]);
  });
});

it.each([
  ['nothing there', null, { node: null, doorbell: true, allow: true }],
  ['the defaults', keys(), { node: NODE, doorbell: true, allow: true }],
  ['both opted out', keys(null, { doorbell: false, allow: false }), { node: NODE, doorbell: false, allow: false }],
  ['an entry that runs something else', { command: 'npx', args: ['agent-hub'] }, { node: null, doorbell: true, allow: false }],
])('what an earlier install chose: %s', (_name, entry, kept) => expect(keptChoices(entry)).toEqual(kept));

describe('what would stop it', () => {
  const config = (entry: object, more: object = {}) => ({ mcp_servers: { 'agent-hub': { ...keys(), ...entry }, ...more } });
  it.each<[string, Record<string, unknown>, string | null]>([
    ['a plain install', config({}), null],
    ['switched off', config({ enabled: false }), 'enabled = false'],
    ['a filter without the hook tool', config({ enabled_tools: ['hub_send'] }), 'enabled_tools without "codex_hook"'],
    ['a filter with it', config({ enabled_tools: ['codex_hook', 'hub_send'] }), null],
    ['the hook tool switched off', config({ disabled_tools: ['codex_hook'] }), '"codex_hook" in disabled_tools'],
    ['another tool switched off', config({ disabled_tools: ['hub_ask'] }), null],
    ['a second entry that runs this mcp.js', config({}, { hub: { command: 'node', args: ['d:/TOOLS/agent-hub/dist/mcp.js'] } }), 'codex mcp remove hub'],
    ['a second entry that runs another checkout', config({}, { hub: { command: 'node', args: ['E:\\x\\agent-hub\\dist\\mcp.js'] } }), 'codex mcp remove hub'],
    ['another server', config({}, { other: { command: 'node', args: ['D:\\other\\dist\\mcp.js'] } }), null],
    ['hooks in config.toml', { hooks: { Stop: [{ hooks: [] }] } }, 'hooks in config.toml as well'],
    ["only Codex's own notes about hooks there", { hooks: { state: { x: { enabled: false } } } }, null],
  ])('%s', (_name, cfg, text) => {
    const found = configWarnings(cfg, MCP, true);
    if (text === null) expect(found).toEqual([]);
    else expect(found).toEqual([expect.stringContaining(text)]);
  });

  it('knows this mcp.js also in a folder with another name', () => {
    const second = config({}, { hub: { command: 'node', args: ['D:/mine/dist/mcp.js'] } });
    expect(configWarnings(second, 'D:\\mine\\dist\\mcp.js', true)).toEqual([expect.stringContaining('codex mcp remove hub')]);
  });

  it('without hooks, what only hooks need is no problem', () => {
    expect(configWarnings({ ...config({ enabled_tools: ['hub_send'], disabled_tools: ['codex_hook'] }), hooks: { Stop: [{}] } }, MCP, false)).toEqual([]);
  });
});

it('the entry to paste is TOML: Windows paths as literal strings, absent keys left out', () => {
  const block = entryBlock({ command: NODE, args: ["D:\\it's\\mcp.js", '--no-wake'], tool_timeout_sec: 150, gone: null });
  expect(block).toEqual(['[mcp_servers.agent-hub]', "command = 'C:\\nodejs\\node.exe'", 'args = ["D:\\\\it\'s\\\\mcp.js", "--no-wake"]', 'tool_timeout_sec = 150']);
});
