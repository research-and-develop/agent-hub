/**
 * Test contexts. One context = one agent process. Agents that must see each
 * other share a hub FILE (`sharedHub()`); each context still opens its own
 * connection, exactly like separate processes do.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createHubContext, type HubContext } from './context';
import type { DbOpener } from './db/open';
import type { GitDirFinder } from './gitDirs';
import type { GitPort } from './git';
import { createLogger } from './log';
import { BranchName, EpochMs, GitSha } from './schemas';

export const TEST_HEAD = GitSha.parse('c69f3824'.padEnd(40, '0'));

export interface TestClock {
  t: number;
  advance(ms: number): void;
}

export function testClock(start = 1_000_000): TestClock {
  return {
    t: start,
    advance(ms) {
      this.t += ms;
    },
  };
}

export function fakeGit(over: Partial<GitPort> = {}): GitPort {
  return {
    context: () => ({ worktree: 'D:\\dev\\repo', branch: BranchName.parse('master'), head: TEST_HEAD }),
    commitsTouchingSince: () => null,
    ...over,
  };
}

export interface TestContextOptions {
  clock?: TestClock;
  dbPath?: string;
  pid?: number;
  ppid?: number;
  isPidAlive?: (pid: number) => boolean;
  git?: GitPort;
  env?: NodeJS.ProcessEnv;
  open?: DbOpener;
  findGitDirs?: GitDirFinder;
}

export function testHubContext(opts: TestContextOptions = {}): HubContext & { logs: string[] } {
  const logs: string[] = [];
  const clock = opts.clock ?? testClock();
  const ctx = createHubContext({
    cwd: process.cwd(),
    env: { AGENT_HUB_DB: opts.dbPath ?? ':memory:', ...opts.env },
    log: createLogger('test', { level: 'debug', sink: (l) => logs.push(l) }),
    now: () => EpochMs.parse(clock.t),
    pid: opts.pid ?? 4242,
    ppid: opts.ppid ?? 4141,
    isPidAlive: opts.isPidAlive ?? (() => true),
    git: opts.git ?? fakeGit(),
    ...(opts.open ? { open: opts.open } : {}),
    ...(opts.findGitDirs ? { findGitDirs: opts.findGitDirs } : {}),
  });
  return Object.assign(ctx, { logs });
}

/**
 * A temp hub file several agent contexts can share. The directory is created
 * on the first `agent()` — the `afterEach` that replaces a used hub with a
 * fresh one would otherwise leak one empty temp dir per test file.
 * `cleanup()` closes every context and deletes the directory.
 */
export function sharedHub() {
  let dir: string | null = null;
  const clock = testClock();
  const contexts: HubContext[] = [];
  let nextPid = 5000;
  let nextPpid = 9000; // a harness process per agent unless a test shares one
  const dbPath = () => path.join((dir ??= mkdtempSync(path.join(os.tmpdir(), 'agent-hub-shared-'))), 'hub.db');
  return {
    clock,
    agent(opts: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) {
      const ctx = testHubContext({ pid: nextPid++, ppid: nextPpid++, ...opts, dbPath: dbPath(), clock });
      contexts.push(ctx);
      return ctx;
    },
    cleanup() {
      for (const c of contexts) c.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = null;
    },
  };
}
