import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { isHubError } from '../../core/errors';
import { findOnPath } from '../../adapters/shared/findOnPath';
import { cmdLine } from './claudeCli';
import { nodeSettingsFs as fs } from './settingsFile';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-settings-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const conflict = (f: () => void) => {
  try {
    f();
    expect.unreachable();
  } catch (e) {
    expect(isHubError(e) && e.code).toBe('CONFLICT');
  }
};

describe('nodeSettingsFs', () => {
  it('a missing file reads as nothing; writing creates its directories, no .bak, no temp left', () => {
    const file = path.join(dir, '.claude', 'settings.local.json');
    const seen = fs.read(file);
    expect(seen).toEqual({ text: null, mtimeMs: null });
    fs.write(file, '{}\n', seen);
    expect(readFileSync(file, 'utf8')).toBe('{}\n');
    expect(readdirSync(path.dirname(file))).toEqual(['settings.local.json']);
  });

  it('replacing keeps the old content as .bak', () => {
    const file = path.join(dir, 'settings.json');
    writeFileSync(file, '{"model":"opus"}');
    fs.write(file, '{"model":"opus","hooks":{}}\n', fs.read(file));
    expect(readFileSync(file, 'utf8')).toBe('{"model":"opus","hooks":{}}\n');
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{"model":"opus"}');
    expect(readdirSync(dir).sort()).toEqual(['settings.json', 'settings.json.bak']);
  });

  it('a file changed since we read it is not overwritten', () => {
    const file = path.join(dir, 'settings.json');
    writeFileSync(file, '{"a":1}');
    const seen = fs.read(file);
    writeFileSync(file, '{"a":2}');
    utimesSync(file, new Date(), new Date(Date.now() + 5000)); // a later save, whatever the clock resolution
    conflict(() => fs.write(file, '{"ours":true}', seen));
    expect(readFileSync(file, 'utf8')).toBe('{"a":2}');
    expect(readdirSync(dir)).toEqual(['settings.json']); // no temp, no .bak
  });

  it('a file that appeared since we read "missing" is not overwritten', () => {
    const file = path.join(dir, 'settings.json');
    const seen = fs.read(file);
    writeFileSync(file, '{"theirs":true}');
    conflict(() => fs.write(file, '{"ours":true}', seen));
    expect(readFileSync(file, 'utf8')).toBe('{"theirs":true}');
  });

  it('remove keeps it as .bak, and refuses a changed file', () => {
    const file = path.join(dir, 'settings.local.json');
    writeFileSync(file, '{"hooks":{}}');
    const seen = fs.read(file);
    fs.remove(file, seen);
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(`${file}.bak`, 'utf8')).toBe('{"hooks":{}}');
    writeFileSync(file, '{}');
    conflict(() => fs.remove(file, seen));
  });
});

describe('findOnPath', () => {
  const have = (...files: string[]) => (p: string) => files.includes(p);
  it('Windows: PATHEXT order, first directory wins, quoted PATH entries', () => {
    const env = { PATH: 'C:\\a;"C:\\b c";C:\\d', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    expect(findOnPath('claude', env, 'win32', have('C:\\b c\\claude.cmd', 'C:\\d\\claude.exe'))).toBe('C:\\b c\\claude.cmd');
    expect(findOnPath('claude', env, 'win32', have('C:\\d\\claude.cmd', 'C:\\d\\claude.exe'))).toBe('C:\\d\\claude.exe');
    expect(findOnPath('claude', { Path: 'C:\\d' }, 'win32', have('C:\\d\\claude.exe'))).toBe('C:\\d\\claude.exe');
  });
  it('POSIX: no extensions', () => {
    expect(findOnPath('claude', { PATH: '/usr/bin:/home/me/.local/bin' }, 'linux', have('/home/me/.local/bin/claude'))).toBe('/home/me/.local/bin/claude');
  });
  it('not there → null', () => {
    expect(findOnPath('claude', { PATH: 'C:\\a' }, 'win32', have())).toBeNull();
  });
});

describe('cmdLine (a .cmd claude runs through cmd.exe)', () => {
  it('quotes every part', () => {
    expect(cmdLine('C:\\npm\\claude.cmd', ['mcp', 'add', '--', 'C:\\Program Files\\nodejs\\node.exe'])).toBe(
      '"C:\\npm\\claude.cmd" "mcp" "add" "--" "C:\\Program Files\\nodejs\\node.exe"',
    );
  });
  it.each(['a"b', '100%', 'x&y', 'x|y', 'a^b', 'a<b', 'a\nb'])('refuses %j', (arg) => {
    expect(() => cmdLine('claude.cmd', [arg])).toThrow(/cmd\.exe/);
  });
});
