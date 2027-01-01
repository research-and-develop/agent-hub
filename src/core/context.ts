/**
 * The per-process hub context shared by the MCP server and the CLI.
 *
 * The DB opens lazily: an MCP server whose hub folder can't be written still
 * comes up, and the first tool call gets a readable HUB_UNAVAILABLE error
 * instead of the agent seeing an opaque "server failed to start". The file is
 * machine-wide (core/location.ts); `project()` says which repo this session
 * works in (core/project.ts), null outside one.
 *
 * `session` is this process's own registration. One MCP server process is
 * one agent session: it registers once, heartbeats on a timer, and ends the
 * session when it exits. The CLI and hooks never register: only a context
 * created with `defaultNames` (the MCP server) joins under a default name.
 */
import type { DatabaseSync } from 'node:sqlite';

import { openHubDb, type DbOpener } from './db/open';
import { HubError } from './errors';
import { createGitPort, type GitPort } from './git';
import { locateGitDirs, type GitDirFinder, type GitDirs } from './gitDirs';
import { hubPathWarning, resolveHubLocation, type HubLocation } from './location';
import { createLogger, type Logger } from './log';
import { projectOf, type ProjectFinder } from './project';
import {
  AgentName,
  Pid,
  nowMs,
  type AgentKind,
  type EpochMs,
  type HarnessKind,
  type HarnessVersion,
  type ProjectId,
  type ServerBuild,
  type SessionId,
} from './schemas';

/** The harness process a session belongs to, learned from the MCP handshake. */
export interface SessionHarness {
  kind: HarnessKind;
  /** The harness's process id by its adapter's rule; null when the adapter has none. */
  pid: Pid | null;
  version: HarnessVersion | null;
}

export interface SessionState {
  id: SessionId | null;
  /** Harness detected from the MCP client's clientInfo, used when register omits `kind`. */
  clientKind: AgentKind | null;
  /** Set on MCP `initialized` when the client is a known harness. */
  harness: SessionHarness | null;
  /** The row holds `harness.pid`. False while another live server holds that pid. */
  linked: boolean;
  /** The harness names the calling thread on every call (Codex, OpenCode's plugin): nothing joins before a call says whose this process is. */
  threaded: boolean;
  /** With `threaded`: the thread this process serves, and the root thread whose session it is. Fixed by the first call that says so. */
  thread: { id: SessionId; root: SessionId } | null;
}

/** A subagent's process: it acts as the root thread's session, and never owns, renames, revives or ends it. */
export const borrowsSession = (s: SessionState): boolean => s.thread !== null && s.thread.id !== s.thread.root;

/**
 * How a session joins without `hub_register` (`session.ts`):
 * AGENT_HUB_NAME → that name; else, in the MCP server, a default name
 * unless AGENT_HUB_AUTO_REGISTER turns it off; else not at all.
 */
export type AutoRegister = { mode: 'named'; name: AgentName } | { mode: 'default' } | { mode: 'off' };

const OFF = /^(0|false|no|off)$/i;
const ON = /^(1|true|yes|on)?$/i;

/** AGENT_HUB_AUTO_REGISTER: on unless 0/false/no/off; anything unknown warns and stays on. */
export function autoRegisterFromEnv(env: NodeJS.ProcessEnv): { on: boolean; warning: string | null } {
  const raw = env.AGENT_HUB_AUTO_REGISTER?.trim() ?? '';
  if (OFF.test(raw)) return { on: false, warning: null };
  if (ON.test(raw)) return { on: true, warning: null };
  return { on: true, warning: `AGENT_HUB_AUTO_REGISTER must be 1 or 0 (also true/false, yes/no, on/off), not "${raw}"; auto-registration stays on.` };
}

export interface HubContext {
  readonly cwd: string;
  readonly log: Logger;
  readonly pid: Pid;
  /** This process's parent, when it has a valid one (an adapter's pid rule may use it). */
  readonly ppid: Pid | null;
  readonly env: NodeJS.ProcessEnv;
  readonly git: GitPort;
  /** How this session joins without `hub_register`. */
  readonly autoRegister: AutoRegister;
  readonly session: SessionState;
  /** The build of this MCP server, stored on the session it registers; null in the CLI and hooks, or unknown. */
  readonly serverBuild: ServerBuild | null;
  now(): EpochMs;
  isPidAlive(pid: number): boolean;
  location(): HubLocation;
  /** This cwd's common git dir and worktree root (read from disk; git only as fallback). */
  gitDirs(): GitDirs;
  /** The git dirs of another folder (an edited file's), by the same finder; memoised per folder. */
  gitDirsAt(dir: string): GitDirs;
  /** This cwd's project (the walk only, memoised); null outside a readable repo. */
  project(): ProjectId | null;
  db(): DatabaseSync;
  close(): void;
}

/** process.kill(pid, 0) probes without signalling; EPERM still means "exists". */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function createHubContext(opts: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  log?: Logger;
  now?: () => EpochMs;
  pid?: number;
  ppid?: number;
  isPidAlive?: (pid: number) => boolean;
  git?: GitPort;
  /** How to open the hub file. Hooks pass `openForHook` (no create, no migrate). */
  open?: DbOpener;
  /** How to find git dirs. Default `locateGitDirs`; tests inject one to count calls. */
  findGitDirs?: GitDirFinder;
  /** How to find the project. Default `projectOf` (the walk); tests fix it. */
  findProject?: ProjectFinder;
  /** Join under a default name when AGENT_HUB_NAME is unset: the MCP server only. */
  defaultNames?: boolean;
  /** Which build this process runs: the MCP server only. */
  serverBuild?: ServerBuild | null;
}): HubContext {
  const log = opts.log ?? createLogger('agent-hub');
  let location: HubLocation | undefined;
  let db: DatabaseSync | undefined;
  const rawName = opts.env.AGENT_HUB_NAME?.trim();
  const named = rawName ? AgentName.safeParse(rawName) : null;
  if (named && !named.success) log.warn('AGENT_HUB_NAME is not a valid agent name; ignoring it', { value: rawName });
  let autoRegister: AutoRegister = { mode: 'off' };
  if (named?.success) autoRegister = { mode: 'named', name: named.data };
  else if (opts.defaultNames) {
    const policy = autoRegisterFromEnv(opts.env);
    if (policy.warning) log.warn(policy.warning);
    if (policy.on) autoRegister = { mode: 'default' };
  }

  let gitDirs: GitDirs | undefined;
  const findGitDirs = opts.findGitDirs ?? locateGitDirs;
  const resolveGitDirs = (): GitDirs => (gitDirs ??= findGitDirs(opts.cwd, opts.env));
  const dirsAt = new Map<string, GitDirs>();
  const resolveGitDirsAt = (dir: string): GitDirs => {
    let found = dirsAt.get(dir);
    if (!found) dirsAt.set(dir, (found = findGitDirs(dir, opts.env)));
    return found;
  };
  let project: { id: ProjectId | null } | undefined;
  const resolveProject = (): ProjectId | null => (project ??= { id: (opts.findProject ?? projectOf)(opts.cwd, opts.env) }).id;
  const resolve = (): HubLocation => {
    if (location) return location;
    location = resolveHubLocation({ cwd: opts.cwd, env: opts.env });
    const warning = hubPathWarning(location.path);
    if (warning) log.warn(warning, { path: location.path });
    return location;
  };

  return {
    cwd: opts.cwd,
    log,
    pid: Pid.parse(opts.pid ?? process.pid),
    ppid: Pid.safeParse(opts.ppid ?? process.ppid).data ?? null,
    env: opts.env,
    git: opts.git ?? createGitPort(opts.cwd),
    autoRegister,
    session: { id: null, clientKind: null, harness: null, linked: false, threaded: false, thread: null },
    serverBuild: opts.serverBuild ?? null,
    now: opts.now ?? nowMs,
    isPidAlive: opts.isPidAlive ?? isPidAlive,
    location: resolve,
    gitDirs: resolveGitDirs,
    gitDirsAt: resolveGitDirsAt,
    project: resolveProject,
    db() {
      if (!db) {
        const loc = resolve();
        const opened = (opts.open ?? openHubDb)(loc.path, log);
        if (!opened) {
          throw new HubError('HUB_UNAVAILABLE', `No agent-hub database at ${loc.path} yet. Start an agent with the agent-hub MCP server, or run \`hub status\`.`, { path: loc.path, why: 'missing' });
        }
        db = opened;
        log.debug('hub db opened', { path: loc.path, source: loc.source });
      }
      return db;
    },
    close() {
      db?.close();
      db = undefined;
    },
  };
}
