/** Codex's background copy, which runs the hooks, can be older than the `codex` on PATH: when install says so. */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CODEX_HOME } from '../installKit';
import { backgroundFile } from './background';
import { fakeCodex, installCodex, type FakeCodexOptions } from './codexKit';

const UPDATE = 'run: codex app-server daemon update (on Windows in PowerShell; from Git Bash it fails)';
const NOTE = "note: Codex's background process, which runs the hooks, is still 0.179.0. That works, but your codex command is 0.180.0.";
const WARNING = "warning: the hooks won't run yet: Codex's background process, which runs them, is still 0.161.0, and they need 0.179.0.";

function withBackground(pkg: unknown, opts: FakeCodexOptions = {}) {
  const f = fakeCodex(opts);
  if (pkg !== undefined) f.seed(backgroundFile(CODEX_HOME), pkg);
  return f;
}

describe("hub install codex: the version of Codex's background process", () => {
  it('is read where Codex keeps its copy', () => {
    expect(backgroundFile(CODEX_HOME)).toBe(path.join(CODEX_HOME, 'packages', 'app-server-daemon', 'current', 'codex-package.json'));
  });

  it.each<[string, string, string[], string]>([
    ['older, but the hooks work', '0.179.0', [], NOTE],
    ['too old for the hooks', '0.161.0', [], WARNING],
    ['in a dry run too', '0.161.0', ['--dry-run'], WARNING],
  ])('%s', async (_name, version, argv, text) => {
    const r = await installCodex(withBackground({ version }), ...argv);
    expect(r.code).toBe(0);
    expect(r.out).toContain(text);
    expect(r.out).toContain(UPDATE);
  });

  it('said again by --update', async () => {
    const f = withBackground({ version: '0.180.0' });
    expect((await installCodex(f)).out).not.toContain('background process');
    f.seed(backgroundFile(CODEX_HOME), { version: '0.179.0' });
    expect((await installCodex(f, '--update')).out).toContain(NOTE);
  });

  it.each<[string, unknown, FakeCodexOptions?]>([
    ['there is no copy', undefined],
    ['the same version', { version: '0.180.0' }],
    ['a newer one', { version: '0.181.0' }],
    ['a version that is none', { version: 'nightly' }],
    ['no version', { layoutVersion: 2 }],
    ['not an object', '["0.161.0"]'],
    ['not JSON', '{'],
    ['a codex too old for hooks: that is said instead', { version: '0.161.0' }, { version: '0.170.0' }],
  ])('nothing to say: %s', async (_name, pkg, opts) => {
    const r = await installCodex(withBackground(pkg, opts));
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('background process');
  });

  it('a file that can not be read does not stop the install', async () => {
    const f = fakeCodex();
    const { read } = f.deps.fs;
    f.deps.fs.read = (file) => {
      if (file === backgroundFile(CODEX_HOME)) throw new Error('EACCES');
      return read(file);
    };
    const r = await installCodex(f);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(f.entry()).toBeDefined();
  });
});
