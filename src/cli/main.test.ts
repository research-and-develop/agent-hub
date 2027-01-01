import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { LATEST_SCHEMA_VERSION } from '../core/db/migrate';
import { testHubContext } from '../core/testContext';
import { HUB_VERSION } from '../core/version';
import { bufferIo } from './io';
import { main } from './main';

async function run(...argv: string[]) {
  return runIn(testHubContext(), ...argv);
}

async function runIn(ctx: ReturnType<typeof testHubContext>, ...argv: string[]) {
  const io = bufferIo();
  const code = await main(argv, ctx, io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** A repo the walk recognises (`.git/HEAD`), with or without an old per-repo hub file. */
function tempRepo(withLeftover: boolean): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-cli-'));
  mkdirSync(path.join(dir, '.git'));
  writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/master\n');
  if (withLeftover) writeFileSync(path.join(dir, '.git', 'agent-hub.db'), '');
  return dir;
}

describe('hub CLI', () => {
  it('status prints a human summary', async () => {
    const r = await run('status');
    expect(r.code).toBe(0);
    expect(r.out).toContain(`schema:   v${LATEST_SCHEMA_VERSION}`);
    expect(r.out).toContain('AGENT_HUB_DB');
    expect(r.out).toContain('agents:   0 live, in 0 projects');
    expect(r.out).toContain('keeps:    30 days');
  });

  it.each([true, false])('status names a leftover per-repo hub file (present: %s)', async (present) => {
    const dir = tempRepo(present);
    try {
      const ctx = testHubContext({ cwd: dir, env: { GIT_CEILING_DIRECTORIES: path.dirname(dir) } });
      const r = await runIn(ctx, 'status');
      const json = JSON.parse((await runIn(ctx, 'status', '--json')).out) as { leftover: string | null };
      ctx.close();
      expect(r.out.includes('leftover:')).toBe(present);
      expect(r.out.includes(path.join(dir, '.git', 'agent-hub.db'))).toBe(present);
      expect(json.leftover === null).toBe(!present);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('status --json prints exactly one JSON line', async () => {
    const r = await run('status', '--json');
    expect(r.code).toBe(0);
    expect(r.out.split('\n')).toHaveLength(1);
    expect(JSON.parse(r.out)).toMatchObject({ version: HUB_VERSION, schemaVersion: LATEST_SCHEMA_VERSION, source: 'env' });
  });

  it.each([
    [['nope'], 2, 'unknown command "nope"'],
    [['status', '--bogus'], 2, "Unknown option '--bogus'"],
    [['install', 'claude', '--no-such-flag'], 2, "Unknown option '--no-such-flag'"],
    [['install'], 1, 'INVALID_INPUT: usage: hub install claude'],
    [['install', 'claude', '--scope', 'global'], 1, 'Invalid --scope'],
    [['uninstall', 'gemini'], 1, 'supported agents: claude, codex'],
    [['install', 'codex', '--scope', 'local'], 1, "--scope local isn't there for Codex"],
    [['uninstall', 'codex', '--scope', 'project'], 1, "--scope project isn't there for Codex"],
    [['install', 'claude', '--update'], 1, '--update is for hub install codex'],
  ])('%j exits %i', async (argv, code, message) => {
    const r = await run(...argv);
    expect(r.code).toBe(code);
    expect(r.err).toContain(message);
    expect(r.out).toBe('');
  });

  it('no command prints usage and exits 1; --help exits 0; --version prints it', async () => {
    expect((await run()).code).toBe(1);
    const help = await run('--help');
    expect(help.code).toBe(0);
    expect(help.out).toContain('status');
    expect(help.out).toMatch(/^ {2}install {4}/m);
    expect(help.out).toMatch(/^ {2}uninstall {2}/m);
    expect((await run('--version')).out).toBe(HUB_VERSION);
  });
});
