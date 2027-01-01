/** The `codex app-server` client, against a real child process that speaks its protocol (or doesn't). */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { openAppServer } from './appServer';

const dir = mkdtempSync(path.join(os.tmpdir(), 'hub-app-server-'));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
/** Starts a stand-in: `handlers` is the body of an object of method → (params) => result, or a thrown message. */
function open(handlers: string, { timeoutMs = 5_000, before = '' } = {}) {
  const script = path.join(dir, `${++n}.mjs`);
  writeFileSync(
    script,
    `import { createInterface } from 'node:readline';
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const calls = [];
const on = { initialize: (p) => ({}), ${handlers} };
${before}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  calls.push(method);
  if (id === undefined) return;
  try {
    const result = on[method](params);
    if (result !== undefined) say({ id, result });
  } catch (e) {
    say({ id, error: { code: -32600, message: e.message } });
  }
});`,
  );
  return openAppServer(process.execPath, { env: process.env, cwd: dir, timeoutMs, args: [script] });
}
const layer = (type: string, config: object, profile: string | null = null) => ({ name: { type, profile }, version: `v-${type}`, config });

describe('codex app-server', () => {
  it("reads the user's own config, not what other layers add", async () => {
    const layers = [layer('project', { a: 1 }), layer('user', { a: 2 }, 'work'), layer('user', { a: 3 }), layer('system', { a: 4 })];
    const app = await open(`'config/read': (p) => { if (!p.includeLayers) throw new Error('no layers asked'); return { config: {}, layers: ${JSON.stringify(layers)} }; }`);
    expect(await app.readConfig()).toEqual({ config: { a: 3 }, version: 'v-user' });
    await app.close();
  });

  it('writes every edit in one call, tied to the version it read', async () => {
    const app = await open(`'config/batchWrite': (p) => ({ status: 'okOverridden', version: 'v2', filePath: 'x', overriddenMetadata: { message: JSON.stringify(p) } })`);
    const written = await app.writeConfig([{ keyPath: 'a.b', value: null }, { keyPath: 'a.c', value: [1] }], 'v1');
    expect(written.version).toBe('v2');
    expect(JSON.parse(written.note ?? '')).toEqual({
      expectedVersion: 'v1',
      edits: [{ keyPath: 'a.b', value: null, mergeStrategy: 'replace' }, { keyPath: 'a.c', value: [1], mergeStrategy: 'replace' }],
    });
    await app.close();
  });

  it('lists hooks, with warnings and errors together', async () => {
    const hook = { eventName: 'stop', server: 'agent-hub', tool: 'codex_hook', sourcePath: 'h', enabled: true, trustStatus: 'untrusted' };
    const app = await open(`'hooks/list': () => ({ data: [{ cwd: 'x', hooks: [${JSON.stringify(hook)}], warnings: ['w'], errors: [{ path: 'p', message: 'e' }] }] })`);
    expect(await app.listHooks()).toMatchObject({ hooks: [hook], warnings: ['w', 'e'] });
    await app.close();
  });

  it("ignores Codex's own notices, questions and stray lines, also with an id like ours", async () => {
    const app = await open(`'config/read': () => { say({ method: 'notice', params: {} }); say({ id: 2, method: 'ask', params: {} }); process.stdout.write('not json\\n'); return { layers: [${JSON.stringify(layer('user', { ok: true }))}] }; }`);
    expect((await app.readConfig()).config).toEqual({ ok: true });
    await app.close();
  });

  it.each<[string, string, string, string]>([
    ['an error answer', `'config/read': () => { throw new Error('extra =') }`, '', 'extra ='],
    ['an answer in another form', `'config/read': () => ({ layers: 1 })`, '', "in a form agent-hub doesn't know"],
    ['no answer', `'config/read': () => undefined`, '', 'no answer to config/read in 0.3 s'],
    ['an end in the middle', `'config/read': () => { process.stderr.write('warning\\nlast words\\n'); process.exit(3); }`, '', 'ended (exit 3): last words'],
  ])('%s is an error, and the process still ends', async (_name, handlers, before, text) => {
    const app = await open(handlers, { before, timeoutMs: text.includes('0.3 s') ? 300 : 5_000 });
    await expect(app.readConfig()).rejects.toThrow(text);
    await app.close();
  });

  it('a call after the end fails at once', async () => {
    const app = await open('');
    await app.close();
    await expect(app.readConfig()).rejects.toThrow('ended (exit 0)');
  });

  it('a process that refuses to start the talk is an error', async () => {
    await expect(open('', { before: `process.stderr.write('no such home\\n'); process.exit(1);` })).rejects.toThrow('ended (exit 1): no such home');
    await expect(openAppServer(path.join(dir, 'nothing.exe'), { env: process.env, cwd: dir, timeoutMs: 1_000 })).rejects.toThrow("couldn't be started");
  });

  it('a process that ignores the end of its input is killed', async () => {
    const app = await open('', { before: 'setInterval(() => {}, 1000);' });
    const t0 = Date.now();
    await app.close();
    expect(Date.now() - t0).toBeLessThan(5_000);
  });
});
