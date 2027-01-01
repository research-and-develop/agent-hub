/** `hub install codex` and `hub uninstall codex` on a fake Codex: what they write, in which order, and what they leave alone. */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { JsonObject } from '../../../adapters/codex/install';
import { isHubError } from '../../../core/errors';
import { NodeVersion } from '../../../core/schemas';
import { makeInstall } from '../../commands/install';
import { bufferIo } from '../../io';
import { CODEX_HOME, DIST, NODE, inRepo } from '../installKit';
import { HOOKS, fakeCodex, installCodex, theirs, uninstallCodex } from './codexKit';

const MCP = path.join(DIST, 'mcp.js');
const FROZEN = JSON.parse(readFileSync(new URL('../../../adapters/codex/hooks.frozen.json', import.meta.url), 'utf8')) as { hooks: Record<string, unknown[]> };
const VARS = ['CODEX_HOME', 'CODEX_SQLITE_HOME', 'AGENT_HUB_DB', 'AGENT_HUB_LOG_LEVEL', 'AGENT_HUB_AUTO_REGISTER', 'AGENT_HUB_RETENTION_DAYS'];
const ENTRY = { command: NODE, args: [MCP], tool_timeout_sec: 150, env_vars: VARS, default_tools_approval_mode: 'approve' };

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (isHubError(e)) return `${e.code}: ${e.message}`;
    return String(e);
  }
  return expect.unreachable();
}
/** Nothing of ours anywhere, and no app-server left running. */
function untouched(f: ReturnType<typeof fakeCodex>) {
  expect(f.files.size).toBe(0);
  expect(f.entry()).toBeUndefined();
  expect(f.stillOpen()).toBe(0);
}

describe('hub install codex', () => {
  it.each<[string, string[], JsonObject]>([
    ['by default', [], ENTRY],
    ['--no-doorbell', ['--no-doorbell'], { ...ENTRY, args: [MCP, '--no-wake'] }],
    ['--no-allow', ['--no-allow'], (({ default_tools_approval_mode: _, ...rest }) => rest)(ENTRY)],
    ['--node node', ['--node', 'node'], { ...ENTRY, command: 'node' }],
    ['--scope user is what it does anyway', ['--scope', 'user'], ENTRY],
  ])('writes the MCP keys and the five frozen hooks: %s', async (_name, argv, entry) => {
    const f = fakeCodex();
    const r = await installCodex(f, ...argv);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(f.entry()).toEqual(entry);
    expect(f.json(HOOKS)).toEqual(FROZEN);
    expect(f.stillOpen()).toBe(0);
    expect(r.out).toContain('5 hooks wait for your approval in Codex (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop)');
    expect(r.out).toContain('"Trust all and continue" turns them on');
  });

  it('a second install writes nothing', async () => {
    const f = fakeCodex();
    await installCodex(f);
    const file = f.files.get(HOOKS);
    f.writes.length = 0;
    f.approve();
    const r = await installCodex(f);
    expect(f.writes).toEqual([]);
    expect(f.files.get(HOOKS)).toBe(file);
    expect(r.out).toContain('All 5 hooks are approved in Codex.');
    expect(r.out).toContain('Already installed; nothing was changed.');
    expect(r.out).not.toContain('older Codex');
  });

  it("keeps what the user added to our entry, and every hook of theirs approved, through install, re-install and uninstall", async () => {
    const f = fakeCodex({ config: { model: 'x', mcp_servers: { 'agent-hub': { command: 'C:\\old\\run.exe', args: ['x'], env: { A: '1' }, startup_timeout_sec: 30 }, other: { command: 'o' } } } });
    const older = { hooks: [{ type: 'mcp_tool', server: 'agent-hub', tool: 'codex_hook', timeout: 5 }] };
    f.seed(HOOKS, { hooks: { Stop: [theirs('before'), older, theirs('after')], PreToolUse: [theirs('alone')] } });
    f.approve();
    const all = { before: 'trusted', after: 'trusted', alone: 'trusted' };
    for (const step of [installCodex, installCodex]) {
      await step(f);
      expect(f.theirs()).toEqual(all);
      expect(f.entry()).toEqual({ ...ENTRY, env: { A: '1' }, startup_timeout_sec: 30 });
    }
    const r = await uninstallCodex(f);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(f.theirs()).toEqual(all);
    expect(f.json(HOOKS)).toEqual({ hooks: { Stop: [theirs('before'), { hooks: [] }, theirs('after')], PreToolUse: [theirs('alone')] } });
    expect(f.config()).toEqual({ model: 'x', mcp_servers: { other: { command: 'o' } } });
    expect(f.ran).toEqual([['mcp', 'remove', 'agent-hub']]);
  });

  it('names a hook of ours that changed since it was approved, and counts only those of this file', async () => {
    const f = fakeCodex({ elsewhere: [{ eventName: 'stop', server: 'agent-hub', tool: 'codex_hook', sourcePath: 'D:\\repo\\.codex\\hooks.json', enabled: true, trustStatus: 'untrusted' }] });
    const older = { hooks: [{ type: 'mcp_tool', server: 'agent-hub', tool: 'codex_hook', timeout: 5 }] };
    f.seed(HOOKS, { hooks: { ...FROZEN.hooks, Stop: [older] } });
    f.approve();
    expect((await installCodex(f)).out).toContain('1 hook waits for your approval in Codex (Stop). Until then Codex skips it');
  });

  it('only ever writes keys of our own entry, and never an approval', async () => {
    const f = fakeCodex();
    await installCodex(f);
    await installCodex(f, '--no-doorbell', '--no-allow');
    const keys = f.writes.flat().map((e) => e.keyPath);
    expect(keys.length).toBeGreaterThan(5);
    expect(keys.filter((k) => !k.startsWith('mcp_servers.agent-hub.'))).toEqual([]);
    expect(JSON.stringify([f.writes, f.json(HOOKS)])).not.toMatch(/trust/i);
  });
});

describe('installs that write nothing', () => {
  it('a dry run: the whole plan, no change', async () => {
    const f = fakeCodex();
    const r = await installCodex(f, '--dry-run');
    expect(r.code).toBe(0);
    untouched(f);
    for (const text of ['(dry run: nothing is changed)', '0.180.0 (C:\\bin\\codex.exe)', `node:  ${NODE} (Node 24.18.0)`, 'add [mcp_servers.agent-hub]', 'add 5 hooks', 'starts a turn in an idle session', 'without a prompt']) expect(r.out).toContain(text);
    expect(r.out).not.toContain('Installed');
  });

  it.each<[string, Parameters<typeof fakeCodex>[0], string]>([
    ['no codex', { missing: true }, 'there is no codex on PATH'],
    ['an app-server that does not start', { fail: { open: 'codex app-server ended (exit 1): boom' } }, 'ended (exit 1): boom'],
    ['a refused write', { fail: { write: { at: 1, why: 'invalid type' } } }, "Codex didn't write the MCP entry: invalid type"],
  ])('%s: the entry to paste, and exit 1', async (_name, opts, why) => {
    const f = fakeCodex(opts);
    const r = await installCodex(f, '--no-doorbell');
    expect(r.code).toBe(1);
    untouched(f);
    expect(r.err).toContain(why);
    expect(r.err).toContain('Nothing else was changed');
    expect(r.err).toContain('  [mcp_servers.agent-hub]');
    expect(r.err).toContain(`  args = ['${MCP}', "--no-wake"]`);
    expect(r.err).toContain('then re-run hub install codex');
  });

  it('once the entry is pasted, the next install only has the hooks to write', async () => {
    const f = fakeCodex({ config: { mcp_servers: { 'agent-hub': ENTRY } }, fail: { write: { at: 1, why: 'no' } } });
    expect((await installCodex(f)).code).toBe(0);
    expect(f.writes).toEqual([]);
    expect(f.json(HOOKS)).toEqual(FROZEN);
  });

  it.each<[string, Parameters<typeof fakeCodex>, string[], RegExp]>([
    ['another scope', [], ['--scope', 'project'], /^INVALID_INPUT: --scope project isn't there for Codex/],
    ['a Node that is too old', [{}, { answer: { kind: 'node', version: NodeVersion.parse('20.1.0'), real: NODE } }], ['--node', 'node'], /^INVALID_INPUT: The node on PATH is Node 20\.1\.0 here/],
    ['a launcher', [{}, { answer: { kind: 'launcher' } }], ['--node', 'node'], /as Volta's does\. Agent-hub records only the real one\. Nothing was changed/],
    ['a config Codex cannot read', [{ fail: { read: 'config.toml:1:5: extra `=`' } }], [], /^EXTERNAL_FAILED: Codex couldn't read its config: config\.toml:1:5: extra `=`\. Nothing was changed/],
    ['no Codex home yet', [{}, { gone: [CODEX_HOME] }], [], /^NOT_FOUND: Codex has no folder .*Start codex once/],
    ['no mcp.js', [{}, { gone: [MCP] }], [], /^NOT_FOUND: No mcp\.js beside this hub\.js/],
  ])('refuses %s', async (_name, args, argv, text) => {
    const f = fakeCodex(...args);
    expect(await refusal(installCodex(f, ...argv))).toMatch(text);
    untouched(f);
  });

  it('a hooks.json that can not be edited safely: the config is not touched either', async () => {
    const f = fakeCodex();
    f.seed(HOOKS, '{"hooks": [');
    expect(await refusal(installCodex(f))).toContain('is not valid JSON');
    expect(f.writes).toEqual([]);
    expect(f.files.get(HOOKS)?.text).toBe('{"hooks": [');
  });
});

describe('when hooks.json can not be written', () => {
  it.each<[string, JsonObject]>([
    ['an entry that was not there goes again', { model: 'x', mcp_servers: {} }],
    ['an earlier entry is as it was', { mcp_servers: { 'agent-hub': { command: 'C:\\old.exe', args: [MCP], env: { A: '1' } } } }],
  ])('%s', async (_name, config) => {
    const f = fakeCodex({ config }, { failWrite: true });
    expect(await refusal(installCodex(f))).toContain('disk full');
    expect(f.writes).toHaveLength(2);
    expect(f.config()).toEqual(config);
    expect(f.stillOpen()).toBe(0);
  });

  it('says so when the entry can not be put back', async () => {
    const f = fakeCodex({ fail: { write: { at: 2, why: 'gone' } } }, { failWrite: true });
    const io = bufferIo();
    const r = Promise.resolve(makeInstall(() => f.deps).run({ values: {}, positionals: ['codex'] }, inRepo(), io));
    expect(await refusal(r)).toContain('disk full');
    expect(io.stderr.join('\n')).toContain('that failed too: gone. Run hub install codex again, or take the entry out: codex mcp remove agent-hub');
  });
});

describe('a Codex that can not run our hooks', () => {
  it.each([
    ['too old', '0.178.0', 'Codex 0.178.0 is older than 0.179.0'],
    ['unreadable', '', "couldn't read the Codex version (boom)"],
  ])('%s: the MCP server only, and hooks that are there go', async (_name, version, why) => {
    const f = fakeCodex();
    await installCodex(f);
    f.opts.version = version;
    f.seed(HOOKS, { hooks: { ...FROZEN.hooks, Stop: [...(FROZEN.hooks.Stop ?? []), theirs('mine')] } });
    const r = await installCodex(f);
    expect(r.code).toBe(0);
    expect(r.out).toContain(why);
    expect(f.entry()).toEqual(ENTRY);
    expect(f.json(HOOKS)).toEqual({ hooks: { Stop: [{ hooks: [] }, theirs('mine')] } });
    expect(r.out).not.toContain('approv');
  });
});

describe('what the user is told', () => {
  it.each<[string, Parameters<typeof fakeCodex>[0], string[], string]>([
    ['our entry switched off', { config: { mcp_servers: { 'agent-hub': { enabled: false } } } }, [], 'warning: [mcp_servers.agent-hub] has enabled = false'],
    ['hooks in config.toml too', { config: { hooks: { Stop: [{ hooks: [] }] } } }, [], 'warning: there are hooks in config.toml as well'],
    ['a second entry', { config: { mcp_servers: { hub: { command: 'node', args: [MCP] } } } }, [], 'codex mcp remove hub'],
    ['older apps on the same home', {}, [], 'ignores all of hooks.json if it is older than 0.179.0'],
    ['a config that overrides ours', { overridden: 'set by /etc/codex' }, [], 'another Codex config overrides part of this: set by /etc/codex'],
    ['whose PATH a bare node is found on', {}, ['--node', 'node'], 'keeps the PATH of the window that started it'],
    ['hooks Codex does not load', { warnings: ['failed to parse hooks.json'] }, [], 'Codex lists 0 of our 5 hooks. It says: failed to parse hooks.json.'],
    ['an approval check that failed', { fail: { list: 'no answer' } }, [], "couldn't ask Codex which hooks are approved (no answer)"],
  ])('%s', async (_name, opts, argv, text) => {
    const r = await installCodex(fakeCodex(opts), ...argv);
    expect(r.code).toBe(0);
    expect(r.out).toContain(text);
  });
});

describe('hub install codex --update', () => {
  it.each<[string, Parameters<typeof fakeCodex>[0], string]>([
    ['no codex', { missing: true }, 'there is no codex on PATH'],
    ['never installed', {}, 'agent-hub is not installed for Codex'],
    ['only an entry the user wrote', { config: { mcp_servers: { 'agent-hub': { command: 'node', args: [MCP] } } } }, 'agent-hub is not installed for Codex'],
  ])('does nothing where there is no install: %s', async (_name, opts, why) => {
    const f = fakeCodex(opts);
    const before = structuredClone(f.config());
    const r = await installCodex(f, '--update');
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe(`hub install codex --update: ${why}, so there is nothing to update.`);
    expect(f.config()).toEqual(before);
    expect(f.files.size + f.writes.length).toBe(0);
  });

  it('keeps the choices of the install, and refreshes what moved', async () => {
    const f = fakeCodex();
    await installCodex(f, '--no-doorbell', '--no-allow', '--node', 'node');
    const chosen = structuredClone(f.entry());
    f.writes.length = 0;
    await installCodex(f, '--update');
    expect(f.writes).toEqual([]);
    f.deps.distDir = path.join('E:', 'moved', 'dist');
    await installCodex(f, '--update');
    expect(f.entry()).toEqual({ ...chosen, args: [path.join('E:', 'moved', 'dist', 'mcp.js'), '--no-wake'] });
  });

  it('a plain install goes back to the defaults, but keeps the Node', async () => {
    const f = fakeCodex();
    await installCodex(f, '--no-doorbell', '--no-allow', '--node', 'node');
    await installCodex(f);
    expect(f.entry()).toEqual({ ...ENTRY, command: 'node' });
  });
});

describe('hub uninstall codex', () => {
  it('leaves nothing of ours: a hooks.json that held only ours is deleted', async () => {
    const f = fakeCodex();
    await installCodex(f);
    const r = await uninstallCodex(f);
    expect(r.code).toBe(0);
    untouched(f);
  });

  it('does not ask a Codex that has no home yet', async () => {
    const f = fakeCodex({}, { gone: [CODEX_HOME] });
    expect((await uninstallCodex(f)).code).toBe(0);
    expect(f.ran).toEqual([]);
  });

  it('a dry run, and a PC without codex, change nothing', async () => {
    const f = fakeCodex();
    await installCodex(f);
    const before = f.files.get(HOOKS);
    expect((await uninstallCodex(f, '--dry-run')).out).toContain('remove 5 hook(s) of ours');
    f.opts.missing = true;
    const r = await uninstallCodex(f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('codex mcp remove agent-hub');
    expect(f.files.get(HOOKS)).toBe(before);
    expect(f.ran).toEqual([]);
  });

  it('warns when a hook of the user has to move', async () => {
    const f = fakeCodex();
    const ours = (FROZEN.hooks.Stop?.[0] as { hooks: unknown[] }).hooks[0];
    f.seed(HOOKS, { hooks: { Stop: [{ hooks: [ours, { type: 'command', command: 'mine' }] }] } });
    expect((await uninstallCodex(f)).out).toContain('note: 1 hook(s) of yours shared a group with ours');
  });

  it('a failed codex mcp remove is named', async () => {
    const f = fakeCodex({ fail: { remove: 'locked' } });
    expect(await refusal(uninstallCodex(f))).toMatch(/^EXTERNAL_FAILED: The hooks are gone, but codex mcp remove agent-hub failed \(exit 1: locked\)/);
  });
});
