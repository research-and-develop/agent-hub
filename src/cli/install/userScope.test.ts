/**
 * S2: user scope by default, every hub tool allowed (with an opt-out), other
 * projects' own installs named, and hook files that are gone reported.
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { makeStatus } from '../commands/status';
import { DIST, LOCAL, NODE, PROJECT, REPO, STATE, USER, fakeDeps, hookCount, inRepo, install, mcp, outsideRepo, run, uninstall } from './installKit';

const RULE = 'mcp__agent-hub';
const HOOK_JS = path.join(DIST, 'hook.js');

describe('the allow rule', () => {
  it("is added once beside the user's own rules, also after a second install", async () => {
    const f = fakeDeps();
    f.seed(USER, { permissions: { allow: ['Bash(ls)'], deny: ['mcp__agent-hub__hub_send'] } });
    await install(f);
    await install(f);
    expect(f.json(USER).permissions).toEqual({ allow: ['Bash(ls)', RULE], deny: ['mcp__agent-hub__hub_send'] });
  });

  it('an install from before the rule: one more install adds it, the next writes nothing', async () => {
    const f = fakeDeps();
    await install(f, '--no-allow');
    await install(f);
    const once = f.files.get(USER);
    await install(f);
    expect(f.json(USER).permissions).toEqual({ allow: [RULE] });
    expect(f.files.get(USER)).toBe(once);
  });

  it('--no-allow leaves it out, and removes an earlier one', async () => {
    const f = fakeDeps();
    await install(f, '--no-allow');
    expect(f.json(USER).permissions).toBeUndefined();
    await install(f);
    const r = await install(f, '--no-allow');
    expect(r.out).toContain('allow: no rule (--no-allow); the earlier one is removed');
    expect(f.json(USER).permissions).toBeUndefined();
    expect(hookCount(f.json(USER))).toBe(7);
  });

  it('a scope move takes it out of the old scope', async () => {
    const f = fakeDeps();
    f.seed(LOCAL, { permissions: { allow: ['Bash(ls)', RULE] } });
    await install(f, '--scope', 'project');
    expect(f.json(PROJECT).permissions).toEqual({ allow: [RULE] });
    const r = await install(f);
    expect(f.json(LOCAL)).toEqual({ permissions: { allow: ['Bash(ls)'] } });
    expect(f.files.has(PROJECT)).toBe(false);
    expect(r.out).toContain('remove our allow rule');
  });

  it('the dry run prints the rule and writes nothing', async () => {
    const f = fakeDeps();
    const r = await install(f, '--dry-run');
    expect(r.out).toContain(`allow: ${RULE} in permissions.allow: every hub tool runs without a prompt (--no-allow leaves it out)`);
    expect((await install(f, '--dry-run', '--no-allow')).out).toContain('allow: no rule (--no-allow)');
    expect(f.files.size).toBe(0);
  });

  it('project scope warns that the rule is committed, unless it is left out', async () => {
    expect((await install(fakeDeps(), '--scope', 'project')).out).toContain('the allow rule is committed too');
    expect((await install(fakeDeps(), '--scope', 'project', '--no-allow')).out).not.toContain('the allow rule is committed too');
  });
});

describe('uninstall', () => {
  it('takes out our rule and hooks, and nothing else', async () => {
    const f = fakeDeps();
    f.seed(USER, { permissions: { allow: ['Bash(ls)'] }, model: 'opus' });
    await install(f);
    await uninstall(f);
    expect(f.json(USER)).toEqual({ permissions: { allow: ['Bash(ls)'] }, model: 'opus' });
  });

  it('a file left with only our rule is deleted', async () => {
    const f = fakeDeps();
    f.seed(LOCAL, { permissions: { allow: [RULE] } });
    await uninstall(f);
    expect(f.files.has(LOCAL)).toBe(false);
  });

  it('--scope local leaves the user install alone', async () => {
    const f = fakeDeps();
    await install(f, '--scope', 'local');
    const local = f.files.get(LOCAL);
    await install(f);
    if (local) f.files.set(LOCAL, local); // an own install beside the user one
    f.calls.length = 0;
    const r = await uninstall(f, '--scope', 'local');
    expect(r.code).toBe(0);
    expect(f.files.has(LOCAL)).toBe(false);
    expect(hookCount(f.json(USER))).toBe(7);
    expect(f.calls).toEqual([mcp('remove', 'local')]);
  });

  it('--scope local outside a repo is refused', async () => {
    const f = fakeDeps();
    await expect(run((await import('../commands/install')).makeUninstall(() => f.deps), ['claude', '--scope', 'local'], outsideRepo())).rejects.toMatchObject({ code: 'NOT_A_GIT_REPO' });
    expect(f.calls).toEqual([]);
  });
});

describe('projects with their own local install', () => {
  const server = { mcpServers: { 'agent-hub': { command: 'node', env: { TOKEN: 'secret' } } } };
  const state = {
    projects: {
      'D:/dev/other': server,
      [REPO.replaceAll('\\', '/')]: server, // this project: the scope move cleans it
      'D:/dev/deleted': server,
      'D:/dev/plain': { mcpServers: { playwright: {} } },
      'D:/dev/odd': 'not an object',
      'D:/dev/none': {},
    },
  };

  it.each([[[]], [['--dry-run']]])('user scope names them with the command to remove each (%j)', async (argv) => {
    const f = fakeDeps({ gone: ['D:/dev/deleted'] });
    f.seed(STATE, state);
    const before = f.files.get(STATE);
    const { out } = await install(f, ...argv);
    expect(out).toContain('1 other project(s) have their own local install');
    expect(out).toContain('    D:/dev/other');
    expect(out).toContain(`run: node "${path.join(DIST, 'hub.js')}" uninstall claude --scope local`);
    expect(out).not.toMatch(/D:\/dev\/(deleted|plain|odd|none)|secret/);
    expect(f.files.get(STATE)).toBe(before);
  });

  it.each([
    ['another scope', state, ['--scope', 'local']],
    ['no state file', null, []],
    ['a state file that is not JSON', '{', []],
    ['no projects in it', { projects: [] }, []],
  ])('says nothing: %s', async (_name, value, argv) => {
    const f = fakeDeps();
    if (value !== null) f.seed(STATE, value);
    const r = await install(f, ...argv);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('other project(s)');
  });
});

describe('recorded hook files that no longer exist', () => {
  const status = (f: ReturnType<typeof fakeDeps>, ...argv: string[]) => run(makeStatus(() => f.deps), argv, inRepo());

  it.each([
    ['hook.js', HOOK_JS],
    ['node.exe', NODE],
  ])('hub status reports a missing %s with its settings file and the fix', async (_name, missing) => {
    const gone: string[] = [];
    const f = fakeDeps({ gone });
    await install(f);
    expect((await status(f)).out).not.toContain('no longer exists');
    gone.push(missing);
    const { out } = await status(f);
    expect(out).toContain(`${missing} no longer exists, so the Claude Code hooks in ${USER} do nothing.`);
    expect(out).toContain('hub install claude --scope user');
    expect(JSON.parse((await status(f, '--json')).out)).toMatchObject({ missingHooks: [{ scope: 'user', settings: USER, missing }] });
  });

  it('install says it replaces hooks whose file is gone', async () => {
    const old = path.join('D:', 'old', 'dist', 'hook.js');
    const f = fakeDeps({ gone: [old] });
    f.seed(USER, { hooks: { Stop: [{ hooks: [{ type: 'command', command: NODE, args: [old, 'claude', 'stop'] }] }] } });
    expect((await install(f)).out).toContain(`the hooks in ${USER} run ${old}, which no longer exists; this install replaces them.`);
    expect(JSON.stringify(f.json(USER))).not.toContain('old');
  });

  it('a settings file that is not JSON does not break hub status', async () => {
    const f = fakeDeps();
    f.seed(USER, '{');
    expect((await status(f)).code).toBe(0);
  });
});
