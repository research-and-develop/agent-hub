import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { replaceFiles } from './replaceFiles.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-dist-'));
  writeFileSync(path.join(dir, 'hook.js'), 'old hook');
  writeFileSync(path.join(dir, 'mcp.js'), 'old mcp');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const text = (name: string) => readFileSync(path.join(dir, name), 'utf8');
const NEW = [
  { name: 'hook.js', contents: 'new hook' },
  { name: 'mcp.js', contents: new TextEncoder().encode('new mcp') },
];
const refusal = (code: string) => Object.assign(new Error(code), { code });

describe('replaceFiles', () => {
  it('replaces every file and removes what the new set does not have', () => {
    writeFileSync(path.join(dir, 'gone.js'), 'from an older build');
    replaceFiles(dir, NEW);
    expect(readdirSync(dir).sort()).toEqual(['hook.js', 'mcp.js']);
    expect([text('hook.js'), text('mcp.js')]).toEqual(['new hook', 'new mcp']);
  });

  it('creates the folder on a first build', () => {
    rmSync(dir, { recursive: true });
    replaceFiles(dir, NEW);
    expect(text('hook.js')).toBe('new hook');
  });

  it('every target exists at each rename: a hook starting then finds a whole file', () => {
    const seen: string[][] = [];
    replaceFiles(dir, NEW, (from, to) => {
      seen.push([text('hook.js'), text('mcp.js')]);
      renameSync(from, to);
    });
    expect(seen).toEqual([['old hook', 'old mcp'], ['new hook', 'old mcp']]);
  });

  it('waits for a file another process has open', () => {
    let refusals = 2;
    replaceFiles(dir, NEW, (from, to) => {
      if (refusals-- > 0) throw refusal('EPERM');
      renameSync(from, to);
    });
    expect(text('hook.js')).toBe('new hook');
  });

  it('a failure that will not pass leaves the old files and no temp files', () => {
    expect(() => replaceFiles(dir, NEW, () => { throw refusal('ENOSPC'); })).toThrow('ENOSPC');
    expect(readdirSync(dir).sort()).toEqual(['hook.js', 'mcp.js']);
    expect(text('hook.js')).toBe('old hook');
  });
});
