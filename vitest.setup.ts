/**
 * Runs before every test file (vitest `setupFiles`). The hub file is
 * machine-wide, under %LOCALAPPDATA% or the home folder, so a test that
 * resolves the default location must never reach the user's real hub: every
 * variable the location reads points at a temp folder, and AGENT_HUB_DB /
 * AGENT_HUB_NAME from the developer's shell are dropped.
 *
 * `os.homedir()` is replaced too: tests run in worker threads, whose
 * `process.env` is a private copy, while libuv reads the process's real
 * environment. Code calls it as `os.homedir()` on the shared builtin (never a
 * named import), so even a test passing `env: {}` lands here.
 * Guard: `src/guards/no-real-hub.test.ts`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll } from 'vitest';

const home = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
Object.defineProperty(os, 'homedir', { value: () => home, configurable: true, writable: true });
delete process.env.AGENT_HUB_DB;
delete process.env.AGENT_HUB_NAME;

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});
