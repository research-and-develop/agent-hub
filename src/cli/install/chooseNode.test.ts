/** Which Node `hub install claude` records, with and without `--node`, and what it refuses. */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { NodeVersion } from '../../core/schemas';
import type { NodeAnswer } from './askNode';
import { makeStatus } from '../commands/status';
import { DIST, LOCAL, NODE, USER, fakeDeps, inRepo, install, mcp, run } from './installKit';

const LINK = 'C:\\Users\\me\\scoop\\apps\\nodejs\\current\\node.exe';
const REAL = 'C:\\Users\\me\\scoop\\apps\\nodejs\\24.18.0\\node.exe';
const node = (version: string, real = NODE): NodeAnswer => ({ kind: 'node', version: NodeVersion.parse(version), real });

/** Every Node the hooks in this settings file run with, each once. */
const recorded = (settings: { hooks: Record<string, { hooks: { command: string }[] }[]> }) => [
  ...new Set(Object.values(settings.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)))),
];

describe('what is recorded, in the hooks and the MCP entry', () => {
  it.each<[string, string[], NodeAnswer | undefined, string, string]>([
    ['by default the Node running the install', [], undefined, NODE, `node:  ${NODE} (Node 24.18.0)`],
    ['--node node: the bare word', ['--node', 'node'], undefined, 'node', `node:  node, looked up on PATH at every start (now ${NODE}, Node 24.18.0)`],
    ['--node <link>: the link, not what it leads to', ['--node', LINK], node('24.18.0', REAL), LINK, `node:  ${LINK} (now ${REAL}, Node 24.18.0)`],
    ['--node <path>', ['--node', REAL], undefined, REAL, `node:  ${REAL} (Node 24.18.0)`],
  ])('%s', async (_name, argv, answer, command, line) => {
    const f = fakeDeps(answer ? { answer } : {});
    const r = await install(f, ...argv);
    expect(r.code).toBe(0);
    expect(f.asked).toEqual([command]); // run once, before it is recorded
    expect(recorded(f.json(USER))).toEqual([command]);
    expect(f.calls).toContainEqual(mcp('add', 'user', command));
    expect(r.out).toContain(line);
  });

  it('a dry run checks the Node too, and changes nothing', async () => {
    const f = fakeDeps();
    const r = await install(f, '--dry-run', '--node', 'node');
    expect(r.out).toContain('claude mcp add --scope user agent-hub -- node ');
    expect(f.asked).toEqual(['node']);
    expect(f.files.size + f.calls.length).toBe(0);
  });
});

describe('an install without --node, after an earlier one', () => {
  const answers = (over: Record<string, NodeAnswer>) => (command: string) => over[command] ?? node('24.18.0', command === 'node' ? NODE : command);
  /** `first` was installed; then `over` became true, and a plain install ran. */
  const again = async (first: string[], over: Record<string, NodeAnswer> = {}, ...argv: string[]) => {
    const now: Record<string, NodeAnswer> = {};
    const f = fakeDeps({ answer: (command) => answers(now)(command) });
    await install(f, ...first);
    Object.assign(now, over);
    f.asked.length = f.calls.length = 0;
    return { f, before: f.files.get(USER), out: (await install(f, ...argv)).out };
  };

  it.each<[string, string]>([
    ['the bare word', 'node'],
    ['a link', LINK],
    ['one version', REAL],
  ])('keeps %s that --node recorded, in the hooks and the MCP entry', async (_name, command) => {
    const { f, before, out } = await again(['--node', command]);
    expect(f.files.get(USER)).toBe(before); // not even rewritten
    expect(f.calls).toContainEqual(mcp('add', 'user', command));
    expect(f.asked).toEqual([command]);
    expect(out).toContain('kept from the earlier install');
  });

  it('names the running Node only when the kept one is another', async () => {
    expect((await again(['--node', REAL])).out).toContain(`kept from the earlier install; to use the one running this install: --node "${NODE}"`);
    expect((await again(['--node', LINK], { [LINK]: node('24.18.0', NODE) })).out).toMatch(/kept from the earlier install$/m);
  });

  it('says nothing when the default was recorded', async () => {
    const { f, out } = await again([]);
    expect(f.asked).toEqual([NODE]);
    expect(out).not.toContain('earlier install');
  });

  it.each<[string, string, NodeAnswer, string]>([
    ['gone', LINK, { kind: 'absent' }, `There is no file ${LINK}.`],
    ['too old', LINK, node('22.1.0', REAL), `${LINK} is Node 22.1.0 here`],
    ['no longer on PATH', 'node', { kind: 'absent' }, 'There is no node on PATH here.'],
    ['a launcher now', 'node', { kind: 'launcher' }, 'The node on PATH is a launcher'],
    ['broken', LINK, { kind: 'broken', why: 'EACCES' }, `${LINK} didn't answer like Node (EACCES).`],
  ])('%s: records the running Node instead, and says why', async (_name, command, answer, why) => {
    const { f, out } = await again(['--node', command], { [command]: answer });
    expect(recorded(f.json(USER))).toEqual([NODE]);
    expect(f.calls).toContainEqual(mcp('add', 'user', NODE));
    expect(out).toContain(`replaces the earlier install's Node: ${why}`);
  });

  it('a recorded name we never write (edited by hand) is replaced without running it', async () => {
    const f = fakeDeps();
    await install(f, '--node', 'node');
    f.seed(USER, JSON.stringify(f.json(USER)).replaceAll('"command":"node"', '"command":"node.exe"'));
    f.asked.length = 0;
    const { out } = await install(f);
    expect(out).toContain('replaces the earlier install\'s Node: node.exe is neither "node" nor a full path.');
    expect(f.asked).toEqual([NODE]);
    expect(recorded(f.json(USER))).toEqual([NODE]);
  });

  it('the earlier one and the running one both fail: refused, nothing changed', async () => {
    const now: Record<string, NodeAnswer> = {};
    const f = fakeDeps({ answer: (command) => answers(now)(command) });
    await install(f, '--node', LINK);
    const before = f.files.get(USER);
    Object.assign(now, { [LINK]: { kind: 'absent' }, [NODE]: { kind: 'broken', why: 'EACCES' } });
    f.calls.length = 0;
    await expect(install(f)).rejects.toMatchObject({ code: 'EXTERNAL_FAILED' });
    expect(f.files.get(USER)).toBe(before);
    expect(f.calls).toEqual([]);
  });

  it('--node wins over the earlier one', async () => {
    const { f, out } = await again(['--node', LINK], {}, '--node', NODE);
    expect(recorded(f.json(USER))).toEqual([NODE]);
    expect(f.asked).toEqual([NODE]);
    expect(out).not.toContain('earlier install');
  });

  it('a --node that will not do: leaving it out would keep the earlier one', async () => {
    await expect(again(['--node', LINK], { [REAL]: { kind: 'absent' } }, '--node', REAL)).rejects.toThrow(`Leave out --node to keep ${LINK}`);
    await expect(again(['--node', LINK], { [LINK]: { kind: 'absent' } }, '--node', LINK)).rejects.toThrow(`Leave out --node to record ${NODE}`);
  });

  it('a move to another scope keeps it; the target scope\'s own comes first', async () => {
    const { f } = await again(['--node', LINK], {}, '--scope', 'local');
    expect(recorded(f.json(LOCAL))).toEqual([LINK]);
    expect(f.files.has(USER)).toBe(false);

    const g = fakeDeps();
    await install(g, '--scope', 'local', '--node', LINK);
    const local = g.json(LOCAL);
    await install(g, '--node', REAL);
    g.seed(LOCAL, local); // both scopes have hooks now
    await install(g);
    expect(recorded(g.json(USER))).toEqual([REAL]);
  });

  it('a dry run shows it too', async () => {
    const { f, before, out } = await again(['--node', LINK], {}, '--dry-run');
    expect(out).toContain('kept from the earlier install');
    expect(f.files.get(USER)).toBe(before);
    expect(f.calls).toEqual([]);
  });
});

describe('what is refused, with nothing changed', () => {
  const refused = async (answer: NodeAnswer, ...argv: string[]) => {
    const f = fakeDeps({ answer });
    const e = await install(f, ...argv).then(() => expect.unreachable(), (x: unknown) => x);
    expect(f.files.size + f.calls.length).toBe(0);
    return e;
  };

  it.each<[string, NodeAnswer, string, string]>([
    ['no node on PATH', { kind: 'absent' }, 'node', 'There is no node on PATH here.'],
    ['no such file', { kind: 'absent' }, LINK, `There is no file ${LINK}.`],
    ['not a Node', { kind: 'broken', why: 'exit 0: v1.2.3' }, LINK, `${LINK} didn't answer like Node (exit 0: v1.2.3).`],
    ['a launcher', { kind: 'launcher' }, 'node', 'The node on PATH is a launcher'],
    ['Node 20', node('20.19.5'), 'node', 'The node on PATH is Node 20.19.5 here, and agent-hub needs Node 24 or later.'],
    ['the last Node before 24', node('23.11.1'), LINK, `${LINK} is Node 23.11.1 here`],
  ])('--node: %s', async (_name, answer, command, text) => {
    expect(await refused(answer, '--node', command)).toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining(text) as string,
    });
  });

  it('says what leaving --node out would record', async () => {
    expect(String(await refused({ kind: 'launcher' }, '--node', 'node'))).toContain(`Leave out --node to record ${NODE}`);
  });

  it('without --node: the running Node, when its real path does not work', async () => {
    const e = await refused({ kind: 'broken', why: 'EACCES' });
    expect(e).toMatchObject({ code: 'EXTERNAL_FAILED', message: expect.stringContaining('--node <full path>') as string });
    expect(String(e)).not.toContain('Leave out --node');
  });

  it.each(['node.exe', '.\\node.exe', 'bun'])('--node %s: neither "node" nor a full path', async (value) => {
    const f = fakeDeps();
    await expect(install(f, '--node', value)).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('Invalid --node') as string });
    expect(f.asked).toEqual([]);
  });
});

describe('what the install says could switch the hub off later', () => {
  it.each<[string, string[], NodeAnswer, RegExp | null]>([
    ['the standard installer’s path: nothing', [], node('24.18.0'), null],
    ['node on PATH', ['--node', 'node'], node('24.18.0'), /note: .*whichever node PATH gives them.*older than Node 24, the hub is off/],
    ['a link', ['--node', LINK], node('24.18.0', REAL), /note: .*whatever .*current\\node\.exe leads to.*older than Node 24, the hub is off/],
    ['one version’s folder', ['--node', REAL], node('24.18.0', REAL), /note: .*belongs to one installed Node version; after removing that version, re-run hub install claude/],
  ])('%s', async (_name, argv, answer, note) => {
    const { out } = await install(fakeDeps({ answer }), ...argv);
    if (note === null) expect(out).not.toMatch(/note: (hooks|.*belongs to one)/);
    else expect(out).toMatch(note);
  });

  it('--scope project: a bare node is no absolute path to commit', async () => {
    expect((await install(fakeDeps(), '--scope', 'project')).out).toContain(`commits absolute paths (${NODE}, ${DIST})`);
    expect((await install(fakeDeps(), '--scope', 'project', '--node', 'node')).out).toContain(`commits absolute paths (${DIST})`);
  });
});

describe('hub status after --node', () => {
  const status = (f: ReturnType<typeof fakeDeps>) => run(makeStatus(() => f.deps), [], inRepo());

  it('a bare node is not a missing file', async () => {
    const f = fakeDeps({ gone: ['node', path.resolve('node')] });
    await install(f, '--node', 'node');
    expect((await status(f)).out).not.toContain('no longer exists');
  });

  it('a link that is gone is reported', async () => {
    const gone: string[] = [];
    const f = fakeDeps({ gone, answer: node('24.18.0', REAL) });
    await install(f, '--node', LINK);
    gone.push(LINK);
    expect((await status(f)).out).toContain(`${LINK} no longer exists, so the Claude Code hooks in ${USER} do nothing.`);
  });
});
