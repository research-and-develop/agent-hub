/** Asking a Node what it is, with this very Node as the real one. */
import type { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NodeCommand } from '../../core/schemas';
import { askNode, realNode } from './askNode';

const EXE = path.basename(process.execPath);
const REAL = realpathSync.native(process.execPath);
const ME = { kind: 'node', version: process.versions.node, real: REAL };
const BARE = NodeCommand.parse('node');

let dir = '';
/** A folder that is a link to this Node's own: what a version manager puts on PATH. */
let link = '';
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-node-'));
  link = path.join(dir, 'current');
  symlinkSync(path.dirname(REAL), link, 'junction');
});
afterAll(() => {
  rmSync(link); // the link itself, never what it leads to
  rmSync(dir, { recursive: true, force: true });
});

const withPath = (...dirs: string[]) => ({ ...process.env, PATH: dirs.join(path.delimiter) });

describe('realNode', () => {
  it('resolves a link', () => expect(realNode(path.join(link, EXE))).toBe(REAL));
  it('keeps a path the file system knows nothing about', () => expect(realNode('Z:\\gone\\node.exe')).toBe('Z:\\gone\\node.exe'));
});

describe('askNode, for real', () => {
  it('a full path', () => expect(askNode(NodeCommand.parse(REAL), dir, process.env)).toEqual(ME));
  it('a path through a link', () => expect(askNode(NodeCommand.parse(path.join(link, EXE)), dir, process.env)).toEqual(ME));
  it('node, found through a link on PATH', () => expect(askNode(BARE, dir, withPath(dir, link))).toEqual(ME));

  it.each([
    ['node, with none on PATH', () => askNode(BARE, dir, withPath(dir))],
    ['a file that is not there', () => askNode(NodeCommand.parse(path.join(dir, 'node.exe')), dir, process.env)],
    ['a folder', () => askNode(NodeCommand.parse(link), dir, process.env)],
  ])('absent: %s', (_name, ask) => expect(ask()).toEqual({ kind: 'absent' }));

  it('broken: a file that is no program', () => {
    const file = path.join(dir, 'notes.exe');
    writeFileSync(file, 'not a program');
    expect(askNode(NodeCommand.parse(file), dir, process.env)).toMatchObject({ kind: 'broken' });
  });
});

describe('askNode, what the answer means', () => {
  const ask = (r: { stdout?: string; stderr?: string; status?: number }) =>
    askNode(NodeCommand.parse(REAL), dir, process.env, { run: (() => ({ stdout: '', stderr: '', status: 0, ...r })) as unknown as typeof spawnSync });
  const answer = (over: object) => ({ stdout: `${JSON.stringify({ version: '24.18.0', ppid: process.pid, execPath: REAL, ...over })}\n` });

  it('its parent is us: a node', () => expect(ask(answer({}))).toEqual({ kind: 'node', version: '24.18.0', real: REAL }));
  it('its parent is something in between: a launcher', () => expect(ask(answer({ ppid: process.pid + 1 }))).toEqual({ kind: 'launcher' }));

  it.each([
    ['another program', { stdout: 'v1.2.3' }, 'exit 0: v1.2.3'],
    ['no output', { status: 3 }, 'exit 3: no output'],
    ['an error', { status: 9, stderr: 'bad option: -p\nmore' }, 'exit 9: bad option: -p'],
    ['JSON that is not the answer', { stdout: '{"version":"x"}' }, 'exit 0: {"version":"x"}'],
  ])('broken: %s', (_name, r, why) => expect(ask(r)).toEqual({ kind: 'broken', why }));

  it('a .cmd on PATH on Windows is a launcher, and is not run', () => {
    writeFileSync(path.join(dir, 'node.cmd'), '');
    const run = (() => expect.unreachable()) as unknown as typeof spawnSync;
    expect(askNode(BARE, dir, { PATH: dir, PATHEXT: '.EXE;.CMD' }, { platform: 'win32', run })).toEqual({ kind: 'launcher' });
  });
});
