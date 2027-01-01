/**
 * dist/ as it is really built, started by a Node too old for the hub. A
 * version manager can hand us one at any time (`hub install --node node`), so
 * every entry says so in one line instead of crashing on an import.
 *
 * The old Node is this one in disguise: another version number, and no
 * node:sqlite. Checked with the real Node 18, 20 and 22 on 2026-12-24.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { version } from '../package.json';
import { PLANNED_HOOKS } from '../src/adapters/claude/install';
import { oldNodeLine } from '../src/core/nodeVersion';
import { bundle } from './bundle';
import { replaceFiles } from './replaceFiles';

const OLD = '20.19.5';
const DISGUISE = [
  '--no-experimental-sqlite',
  '--import',
  `data:text/javascript,${encodeURIComponent(`Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${OLD}' } })`)}`,
];
const LINE = oldNodeLine(OLD, process.execPath);

let dir = '';
beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-bundle-'));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}'); // as beside the real dist/
  replaceFiles(path.join(dir, 'dist'), await bundle('silent'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function start(nodeArgs: string[], entry: string, ...args: string[]) {
  return startWith(process.execPath, {}, nodeArgs, entry, ...args);
}

function startWith(exe: string, over: NodeJS.ProcessEnv, nodeArgs: string[], entry: string, ...args: string[]) {
  const env = { ...process.env, AGENT_HUB_DB: path.join(dir, 'hub.db'), ...over };
  const r = spawnSync(exe, [...nodeArgs, path.join(dir, 'dist', entry), ...args], { env, input: '{}', encoding: 'utf8', timeout: 20_000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('on a Node too old for the hub', () => {
  it.each([
    ['mcp.js', []],
    ['hub.js', ['status']],
  ])('%s: one line on stderr, exit 1', (entry, args) => {
    expect(start(DISGUISE, entry, ...args)).toEqual({ code: 1, out: '', err: `${LINE}\n` });
  });

  it('hook.js at session start: tells the user why the hub is off, and fails open', () => {
    const r = start(DISGUISE, 'hook.js', 'claude', 'session-start');
    expect({ ...r, out: JSON.parse(r.out) }).toEqual({ code: 0, out: { systemMessage: LINE }, err: '' });
  });

  const quiet = PLANNED_HOOKS.map((h) => ['claude', h.cli]).filter(([, event]) => event !== 'session-start');
  it.each([...quiet, ['codex', 'session-start']])('hook.js %s %s: says nothing, and fails open', (agent, event) => {
    expect(start(DISGUISE, 'hook.js', agent, event)).toEqual({ code: 0, out: '', err: '' });
  });
});

describe('the OpenCode plugin', () => {
  const files = ['opencode-server.js', 'opencode-tui.js'];
  it.each(files)('%s is a module for Bun: no shebang line, and nothing of the hub’s database', (name) => {
    const code = readFileSync(path.join(dir, 'dist', name), 'utf8');
    expect(code).not.toMatch(/^#!/);
    expect(code).not.toContain('sqlite');
    expect([...code.matchAll(/from\s*"([^"]+)"/g)].map((m) => m[1]).filter((from) => !from?.startsWith('node:'))).toEqual(name.includes('server') ? ['./config.json'] : []);
  });

  it('loads with the config.json beside it', async () => {
    writeFileSync(path.join(dir, 'dist', 'config.json'), JSON.stringify({ node: 'node', mcp: path.join(dir, 'dist', 'mcp.js'), wake: true, build: 'x' }));
    const load = (name: string) => import(pathToFileURL(path.join(dir, 'dist', name)).href) as Promise<{ default: unknown }>;
    for (const name of files) expect((await load(name)).default).toMatchObject({ id: 'agent-hub', setup: expect.any(Function) as unknown });
  });
});

describe('on this Node', () => {
  it('the same files run', () => {
    expect(start([], 'hub.js', '--version')).toEqual({ code: 0, out: `${version}\n`, err: '' });
    expect(start([], 'hook.js', 'claude', 'post-tool-use')).toMatchObject({ code: 0, out: '' });
  });

  it("an install started through a version manager's link records the Node behind it", () => {
    const real = realpathSync.native(process.execPath);
    const link = path.join(dir, 'current');
    symlinkSync(path.dirname(real), link, 'junction');
    try {
      const env = { CLAUDE_CONFIG_DIR: path.join(dir, 'config'), PATH: '' }; // no claude CLI: a dry run needs none
      const r = startWith(path.join(link, path.basename(real)), env, [], 'hub.js', 'install', 'claude', '--dry-run');
      expect(r).toMatchObject({ code: 0, err: '' });
      expect(r.out).toContain(`node:  ${real} (Node ${process.versions.node})`);
      expect(r.out).not.toContain(link);
    } finally {
      rmSync(link); // the link itself, never what it leads to
    }
  });
});
