import { describe, expect, it } from 'vitest';

import { LATEST_SCHEMA_VERSION } from '../core/db/migrate';
import { testHubContext } from '../core/testContext';
import { HUB_VERSION } from '../core/version';
import { bufferIo } from './io';
import { main } from './main';

async function run(...argv: string[]) {
  const io = bufferIo();
  const code = await main(argv, testHubContext(), io);
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

describe('hub CLI', () => {
  it('status prints a human summary', async () => {
    const r = await run('status');
    expect(r.code).toBe(0);
    expect(r.out).toContain(`schema:   v${LATEST_SCHEMA_VERSION}`);
    expect(r.out).toContain('AGENT_HUB_DB');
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
    [['uninstall', 'codex'], 1, 'supported agents: claude'],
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
