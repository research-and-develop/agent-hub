/** Which `codex` is run: the one a shell would end up in, never a leftover; and running it never throws or hangs. */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { findCodex, runCodex } from './codexCli';

const NPM = 'C:\\Users\\me\\AppData\\Roaming\\npm';
const SCOPE = `${NPM}\\node_modules\\@openai`;
const NESTED = `${SCOPE}\\codex\\node_modules\\@openai\\codex-win32-x64`;
const HOISTED = `${SCOPE}\\codex-win32-x64`;
const exeIn = (dir: string, triple = 'x86_64-pc-windows-msvc') => `${dir}\\vendor\\${triple}\\bin\\codex.exe`;
const pkg = (dir: string) => `${dir}\\package.json`;
const SHIM = `${NPM}\\codex.cmd`;
const LEFTOVER = exeIn(`${SCOPE}\\codex`);

describe('findCodex', () => {
  const find = (platform: NodeJS.Platform, files: string[], PATH: string, arch = 'x64') => findCodex({ PATH }, { platform, arch, exists: (f) => files.includes(f) });

  it.each<[string, string[], string | null]>([
    ['npm: the native one inside the package', [SHIM, pkg(NESTED), exeIn(NESTED)], exeIn(NESTED)],
    ['npm: hoisted beside the package', [SHIM, pkg(HOISTED), exeIn(HOISTED)], exeIn(HOISTED)],
    ['both: the inner one, as Node resolves it', [SHIM, pkg(NESTED), exeIn(NESTED), pkg(HOISTED), exeIn(HOISTED)], exeIn(NESTED)],
    ['an old update left one behind: not that one', [SHIM, LEFTOVER, pkg(NESTED), exeIn(NESTED)], exeIn(NESTED)],
    ['only the leftover works: the launcher would fail, so none', [SHIM, LEFTOVER, pkg(NESTED)], null],
    ['an old package without a native one of its own', [SHIM, LEFTOVER], LEFTOVER],
    ['a shim of something else', [SHIM], null],
    ['an .exe on PATH, directly', ['C:\\tools\\codex.exe', SHIM, pkg(NESTED), exeIn(NESTED)], 'C:\\tools\\codex.exe'],
    ['nothing on PATH', [pkg(NESTED), exeIn(NESTED)], null],
  ])('Windows, %s', (_name, files, expected) => {
    expect(find('win32', files, `C:\\tools;${NPM}`)).toBe(expected);
  });

  it('Windows on ARM: its own package; an unknown processor has none', () => {
    const arm = `${SCOPE}\\codex\\node_modules\\@openai\\codex-win32-arm64`;
    const files = [SHIM, pkg(NESTED), exeIn(NESTED), pkg(arm), exeIn(arm, 'aarch64-pc-windows-msvc')];
    expect(find('win32', files, NPM, 'arm64')).toBe(exeIn(arm, 'aarch64-pc-windows-msvc'));
    expect(find('win32', files, NPM, 'ia32')).toBeNull();
  });

  it.each<NodeJS.Platform>(['linux', 'darwin'])('%s: the file on PATH', (platform) => {
    expect(find(platform, ['/opt/bin/codex'], '/usr/bin:/opt/bin')).toBe('/opt/bin/codex');
    expect(find(platform, [], '/usr/bin')).toBeNull();
  });
});

describe('runCodex', () => {
  const node = (code: string, timeoutMs = 20_000) => runCodex(process.execPath, ['-e', code], { env: process.env, timeoutMs });

  it('gives the exit code and what it printed; arguments arrive as they are, without a shell', async () => {
    const odd = 'a "b" & %PATH% $HOME;\\';
    const r = await runCodex(process.execPath, ['-e', 'console.log(process.argv[1]); console.error("err"); process.exitCode = 3', odd], { env: process.env, timeoutMs: 20_000 });
    expect(r).toEqual({ kind: 'exited', status: 3, output: expect.stringMatching(/^a "b" & %PATH% \$HOME;\\\r?\n+err$/) as string });
  });

  it('its input is closed, so it can’t wait for any', async () => {
    expect(await node('process.stdin.resume().on("end", () => process.exit(0))')).toEqual({ kind: 'exited', status: 0, output: '' });
  });

  it('one that takes too long is stopped', async () => {
    expect(await node('setInterval(() => {}, 1000)', 500)).toEqual({ kind: 'timeout' });
  });

  it.each([
    ['no such file', path.join(import.meta.dirname, 'no-codex-here.exe'), []],
    ['an argument no process can get', process.execPath, ['a\0b']],
  ])('%s: a failure, not a throw', async (_name, exe, args) => {
    expect(await runCodex(exe, args, { env: process.env, timeoutMs: 1_000 })).toMatchObject({ kind: 'exited', status: null, output: expect.stringMatching(/ENOENT|null byte/i) as string });
  });
});
