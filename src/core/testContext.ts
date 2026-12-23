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
import { notAGitRepo, type GitDirFinder } from './gitDirs';
import type { GitPort } from './git';
import { createLogger } from './log';
import type { ProjectFinder } from './project';
import { BranchName, EpochMs, GitSha, ProjectId, type ServerBuild } from './schemas';

export const TEST_HEAD = GitSha.parse('c69f3824'.padEnd(40, '0'));
/** The worktree `fakeGit` reports, and the project every test agent is in unless a test says otherwise. */
export const TEST_WORKTREE = 'D:\\dev\\repo';
export const TEST_PROJECT = ProjectId.parse('D:\\dev\\repo\\.git');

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
    context: () => ({ worktree: TEST_WORKTREE, branch: BranchName.parse('master'), head: TEST_HEAD }),
    commitsTouchingSince: () => null,
    ...over,
  };
}

export interface TestContextOptions {
  /** Default: the test process's cwd. */
  cwd?: string;
  clock?: TestClock;
  dbPath?: string;
  pid?: number;
  ppid?: number;
  isPidAlive?: (pid: number) => boolean;
  git?: GitPort;
  env?: NodeJS.ProcessEnv;
  open?: DbOpener;
  findGitDirs?: GitDirFinder;
  findProject?: ProjectFinder;
  /**
   * The repo this agent works in, given as its main worktree folder
   * (`'D:\\dev\\other'`): the project, `findGitDirs` and the fake git all
   * agree on it. `null` = outside any repo. Omitted: TEST_PROJECT, with
   * git dirs found for real as before.
   */
  project?: string | null;
  /** Join under a default name when unregistered, as the MCP server does. Default false. */
  defaultNames?: boolean;
  /** The MCP server build this agent runs. Default: unknown. */
  serverBuild?: ServerBuild;
}

/** How often a context asked each port: hook paths must stay at zero git. */
export interface PortCalls {
  gitContext: number;
  findGitDirs: number;
  findProject: number;
}

/** The ports a `project` option implies; explicit ports in `opts` still win. */
function portsFor(project: string | null) {
  const dirs = project === null ? null : { commonDir: path.join(project, '.git'), worktree: project };
  return {
    git: fakeGit({ context: () => (project === null ? null : { worktree: project, branch: BranchName.parse('master'), head: TEST_HEAD }) }),
    findGitDirs: ((cwd) => {
      if (!dirs) throw notAGitRepo(cwd);
      return dirs;
    }) satisfies GitDirFinder,
    findProject: (() => (dirs ? ProjectId.parse(dirs.commonDir) : null)) satisfies ProjectFinder,
  };
}

export function testHubContext(opts: TestContextOptions = {}): HubContext & { logs: string[]; calls: PortCalls } {
  const logs: string[] = [];
  const calls: PortCalls = { gitContext: 0, findGitDirs: 0, findProject: 0 };
  const clock = opts.clock ?? testClock();
  const implied = opts.project === undefined ? null : portsFor(opts.project);
  const git = opts.git ?? implied?.git ?? fakeGit();
  const findGitDirs = opts.findGitDirs ?? implied?.findGitDirs;
  const findProject: ProjectFinder = opts.findProject ?? implied?.findProject ?? (() => TEST_PROJECT);
  const ctx = createHubContext({
    cwd: opts.cwd ?? process.cwd(),
    env: { AGENT_HUB_DB: opts.dbPath ?? ':memory:', ...opts.env },
    log: createLogger('test', { level: 'debug', sink: (l) => logs.push(l) }),
    now: () => EpochMs.parse(clock.t),
    pid: opts.pid ?? 4242,
    ppid: opts.ppid ?? 4141,
    isPidAlive: opts.isPidAlive ?? (() => true),
    git: {
      ...git,
      context: () => {
        calls.gitContext++;
        return git.context();
      },
    },
    ...(opts.open ? { open: opts.open } : {}),
    ...(findGitDirs
      ? {
          findGitDirs: (cwd: string, env: NodeJS.ProcessEnv) => {
            calls.findGitDirs++;
            return findGitDirs(cwd, env);
          },
        }
      : {}),
    findProject: (cwd, env) => {
      calls.findProject++;
      return findProject(cwd, env);
    },
    ...(opts.defaultNames ? { defaultNames: true } : {}),
    ...(opts.serverBuild ? { serverBuild: opts.serverBuild } : {}),
  });
  return Object.assign(ctx, { logs, calls });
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
