/**
 * Tests never touch the user's real machine-wide hub: under vitest the
 * default location resolves inside the OS temp folder (vitest.setup.ts),
 * whether a test passes the process env or an empty one.
 */
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveHubLocation } from '../core/location';

const inside = (file: string, dir: string) => {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

describe('no test reaches the real hub', () => {
  it.each([
    ['the process env', () => process.env],
    ['an empty env', () => ({})],
  ])('with %s, the default location is inside the OS temp folder', (_name, env) => {
    const file = resolveHubLocation({ cwd: process.cwd(), env: env() }).path;
    expect(inside(file, os.tmpdir()), `${file} is outside ${os.tmpdir()}`).toBe(true);
  });

  it('AGENT_HUB_DB from the developer shell is not inherited', () => {
    expect(process.env.AGENT_HUB_DB).toBeUndefined();
  });
});
