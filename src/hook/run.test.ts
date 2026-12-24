/**
 * dist/hook.js end to end, minus the process: every path writes nothing or
 * exactly one JSON object, never throws, exits 0 (only an async hook's
 * resolved wake exits 2), never spawns a process, and each recorded payload
 * gives its expected output.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerAgent } from '../core/agents/register';
import { resolveHubLocation } from '../core/location';
import { createLogger } from '../core/log';
import { AbsolutePath, EpochMs, HarnessVersion, Pid, RegisterInput } from '../core/schemas';
import { sharedHub } from '../core/testContext';
import { createHookContext } from '../adapters/shared/hookContext';
import type { HookIo } from './io';
import { runHook, type RunHookOptions } from './run';

const spawned = vi.hoisted(() => ({ n: 0 }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const count =
    <F extends (...a: never[]) => unknown>(f: F) =>
    (...args: Parameters<F>) => {
      spawned.n++;
      return f(...args);
    };
  return {
    ...actual,
    execFileSync: count(actual.execFileSync),
    execSync: count(actual.execSync),
    spawnSync: count(actual.spawnSync),
    spawn: count(actual.spawn),
    exec: count(actual.exec),
    execFile: count(actual.execFile),
  };
});

const VERSIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'claude', 'fixtures');
const FIXTURES = path.join(VERSIONS, '2.1.352');
const CLAUDE = 777;

let hub = sharedHub();
let dbPath = '';
beforeEach(() => {
  spawned.n = 0;
  const mcp = hub.agent({ ppid: CLAUDE });
  mcp.session.clientKind = 'claude-code';
  mcp.session.harness = { kind: 'claude-code', pid: Pid.parse(CLAUDE), version: HarnessVersion.parse('2.1.352') };
  registerAgent(mcp, RegisterInput.parse({ name: 'worker', task: 'testing hooks' }));
  dbPath = String(mcp.location().path);
});
afterEach(() => {
  expect(spawned.n, 'a hook path spawned a process').toBe(0);
  hub.cleanup();
  hub = sharedHub();
});

function harness(input: Buffer | string, over: Partial<RunHookOptions> = {}) {
  const writes: string[] = [];
  const logs: string[] = [];
  const io: HookIo = { readAll: async () => (typeof input === 'string' ? Buffer.from(input) : input), write: (j) => void writes.push(j) };
  const log = createLogger('hook-test', { level: 'debug', sink: (l) => logs.push(l) });
  const env = { AGENT_HUB_DB: dbPath, CLAUDE_PID: String(CLAUDE) };
  const opts: RunHookOptions = {
    io,
    env,
    ppid: Pid.parse(1),
    log,
    openContext: (cwd) => createHookContext(cwd, { env, log, isPidAlive: () => true, now: () => EpochMs.parse(hub.clock.t) }),
    ...over,
  };
  return { writes, logs, run: (argv: string[]) => runHook(argv, opts) };
}

/** The contract: nothing, or one line holding one JSON object. */
function expectContract(writes: string[]) {
  expect(writes.length).toBeLessThanOrEqual(1);
  for (const w of writes) {
    expect(w).not.toContain('\n');
    expect(typeof JSON.parse(w)).toBe('object');
  }
}

const payloadFixtures = readdirSync(VERSIONS).flatMap((version) =>
  readdirSync(path.join(VERSIONS, version))
    .filter((f) => f.endsWith('.json') && !f.endsWith('.expected.json') && f !== 'processes.json')
    .map((file) => [version, file] as const),
);
const EVENT_OF: Record<string, string> = {
  SessionStart: 'session-start',
  UserPromptSubmit: 'user-prompt-submit',
  PostToolUse: 'post-tool-use',
  PreToolUse: 'pre-tool-use',
  Stop: 'stop',
};

describe('recorded payloads → expected output (golden, beside each fixture)', () => {
  it.each(payloadFixtures)('%s %s', async (version, file) => {
    const db = hub.agent().db();
    db.prepare('UPDATE agents SET harness_version = ?').run(version);
    const raw = readFileSync(path.join(VERSIONS, version, file), 'utf8');
    const event = EVENT_OF[(JSON.parse(raw) as { hook_event_name: string }).hook_event_name] ?? 'unknown';
    const expected: unknown = JSON.parse(readFileSync(path.join(VERSIONS, version, file.replace(/\.json$/, '.expected.json')), 'utf8'));
    const h = harness(raw);
    await h.run(['claude', event]);
    expectContract(h.writes);
    expect(h.writes.length === 0 ? null : JSON.parse(h.writes[0] ?? '')).toEqual(expected);
    // The run found the session through CLAUDE_PID: it stamped that hooks run.
    expect(db.prepare('SELECT hook_seen_at AS t FROM agents').all()).toEqual([{ t: hub.clock.t }]);
  });
});

describe('every path fails open', () => {
  const startup = readFileSync(path.join(FIXTURES, 'session-start.startup.json'), 'utf8');
  const big = JSON.stringify({ ...JSON.parse(startup), extra: 'x'.repeat(5 * 1024 * 1024) });
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(startup, 'utf16le')]);
  it.each([
    ['no arguments', [], startup],
    ['unknown agent', ['codex', 'stop'], startup],
    ['no event', ['claude'], startup],
    ['unknown event', ['claude', 'pre-compact'], startup],
    ['an extra flag', ['claude', 'session-start', '--verbose'], startup],
    ['empty stdin', ['claude', 'session-start'], ''],
    ['malformed JSON', ['claude', 'session-start'], '{"cwd":'],
    ['JSON but not an object', ['claude', 'session-start'], '[1,2]'],
    ['payload of another event', ['claude', 'stop'], startup],
    ['relative cwd', ['claude', 'session-start'], JSON.stringify({ ...JSON.parse(startup), cwd: 'repo' })],
    ['UTF-16LE payload', ['claude', 'session-start'], utf16],
    ['5 MB payload', ['claude', 'session-start'], big],
  ] as const)('%s', async (_name, argv, input) => {
    const h = harness(input);
    await expect(h.run([...argv])).resolves.toEqual({ exitCode: 0, wake: null });
    expectContract(h.writes);
  });

  it('no hub file yet (machine location, nothing there) → how the session joins, nothing created', async () => {
    const machine = resolveHubLocation({ cwd: process.cwd(), env: {} }).path;
    const h = harness(startup, {
      env: {},
      openContext: (cwd) => createHookContext(cwd, { env: {}, log: createLogger('t', { level: 'silent' }) }),
    });
    await h.run(['claude', 'session-start']);
    expectContract(h.writes);
    expect(h.writes[0]).toContain('gives this session a default name as it starts');
    expect(existsSync(machine)).toBe(false);
  });

  it('an adapter answer is written once, as one JSON line', async () => {
    const h = harness(startup, { adapters: { fake: () => ({ hookSpecificOutput: { additionalContext: 'a\nb' } }) } });
    await h.run(['fake', 'x']);
    expectContract(h.writes);
    expect(JSON.parse(h.writes[0] ?? '')).toEqual({ hookSpecificOutput: { additionalContext: 'a\nb' } });
  });

  it('an adapter that throws → no output, a warning on stderr', async () => {
    const h = harness(startup, {
      adapters: {
        fake: () => {
          throw new Error('boom');
        },
      },
    });
    await expect(h.run(['fake', 'x'])).resolves.toEqual({ exitCode: 0, wake: null });
    expect(h.writes).toEqual([]);
    expect(h.logs.join('\n')).toMatch(/fail open/);
  });
});

describe('outside any repo', () => {
  const startup = readFileSync(path.join(FIXTURES, 'session-start.startup.json'), 'utf8');
  it.each([
    ['a plain folder', (_dir: string) => undefined],
    [
      'a bare repo layout (the walk can not read it)',
      (dir: string) => {
        writeFileSync(path.join(dir, 'HEAD'), 'ref: refs/heads/master\n');
        mkdirSync(path.join(dir, 'objects'));
      },
    ],
  ])('in %s the hook reaches its handler: no project, the session re-oriented, no git spawned', async (_name, layout) => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-norepo-'));
    layout(folder);
    try {
      const probe = createHookContext(AbsolutePath.parse(folder), { env: { GIT_CEILING_DIRECTORIES: path.dirname(folder) }, log: createLogger('t', { level: 'silent' }) });
      expect(probe.project()).toBeNull();
      const env = { AGENT_HUB_DB: dbPath, CLAUDE_PID: String(CLAUDE), GIT_CEILING_DIRECTORIES: path.dirname(folder) };
      const h = harness(JSON.stringify({ ...JSON.parse(startup), cwd: folder }), {
        env,
        openContext: (cwd) => createHookContext(cwd, { env, log: createLogger('t', { level: 'silent' }), isPidAlive: () => true, now: () => EpochMs.parse(hub.clock.t) }),
      });
      await h.run(['claude', 'session-start']);
      expectContract(h.writes);
      expect(h.writes[0]).toContain('you are `worker`');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('an async hook (the doorbell)', () => {
  const startup = readFileSync(path.join(FIXTURES, 'session-start.startup.json'), 'utf8');
  it.each([
    ['resolves to a wake → exit 2 with exactly its text', () => Promise.resolve({ wake: 'wake up' }), { exitCode: 2, wake: 'wake up' }],
    ['resolves to nothing → exit 0', () => Promise.resolve(null), { exitCode: 0, wake: null }],
    ['resolves to an empty wake → exit 0', () => Promise.resolve({ wake: '' }), { exitCode: 0, wake: null }],
    ['rejects → exit 0 (fail open)', () => Promise.reject(new Error('boom')), { exitCode: 0, wake: null }],
    ['a sync answer shaped like a wake is JSON output, exit 0', () => ({ wake: 'not async' }), { exitCode: 0, wake: null }],
  ] as const)('%s', async (_name, fake, exit) => {
    const h = harness(startup, { adapters: { fake } });
    await expect(h.run(['fake', 'x'])).resolves.toEqual(exit);
    if (exit.exitCode === 2) expect(h.writes).toEqual([]);
  });
});
