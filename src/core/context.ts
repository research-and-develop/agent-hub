/**
 * The per-process hub context shared by the MCP server and the CLI.
 *
 * The DB opens lazily: an MCP server started outside a git repo still comes
 * up, and the first tool call gets a readable NOT_A_GIT_REPO error instead of
 * the agent seeing an opaque "server failed to start".
 *
 * `session` is this process's own registration. One MCP server process is
 * one agent session: it registers once, heartbeats on a timer, and ends the
 * session when it exits. The CLI never registers.
 */
import type { DatabaseSync } from 'node:sqlite';

import { openHubDb, type DbOpener } from './db/open';
import { HubError } from './errors';
import { createGitPort, type GitPort } from './git';
import { locateGitDirs, type GitDirFinder, type GitDirs } from './gitDirs';
import { resolveHubLocation, type HubLocation } from './location';
import { createLogger, type Logger } from './log';
import { AgentName, Pid, nowMs, type AgentKind, type EpochMs, type HarnessKind, type HarnessVersion, type SessionId } from './schemas';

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
}

export interface HubContext {
  readonly cwd: string;
  readonly log: Logger;
  readonly pid: Pid;
  /** This process's parent, when it has a valid one (an adapter's pid rule may use it). */
  readonly ppid: Pid | null;
  readonly env: NodeJS.ProcessEnv;
  readonly git: GitPort;
  /** AGENT_HUB_NAME: register automatically under this name on first use. */
  readonly autoName: AgentName | null;
  readonly session: SessionState;
  now(): EpochMs;
  isPidAlive(pid: number): boolean;
  location(): HubLocation;
  /** This cwd's common git dir and worktree root (read from disk; git only as fallback). */
  gitDirs(): GitDirs;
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
}): HubContext {
  const log = opts.log ?? createLogger('agent-hub');
  let location: HubLocation | undefined;
  let db: DatabaseSync | undefined;
  const rawName = opts.env.AGENT_HUB_NAME?.trim();
  const named = rawName ? AgentName.safeParse(rawName) : null;
  if (named && !named.success) log.warn('AGENT_HUB_NAME is not a valid agent name; ignoring it', { value: rawName });

  let gitDirs: GitDirs | undefined;
  const findGitDirs = opts.findGitDirs ?? locateGitDirs;
  const resolveGitDirs = (): GitDirs => (gitDirs ??= findGitDirs(opts.cwd, opts.env));
  const resolve = (): HubLocation =>
    (location ??= resolveHubLocation({ cwd: opts.cwd, env: opts.env, findGitDirs: () => resolveGitDirs() }));

  return {
    cwd: opts.cwd,
    log,
    pid: Pid.parse(opts.pid ?? process.pid),
    ppid: Pid.safeParse(opts.ppid ?? process.ppid).data ?? null,
    env: opts.env,
    git: opts.git ?? createGitPort(opts.cwd),
    autoName: named?.success ? named.data : null,
    session: { id: null, clientKind: null, harness: null, linked: false },
    now: opts.now ?? nowMs,
    isPidAlive: opts.isPidAlive ?? isPidAlive,
    location: resolve,
    gitDirs: resolveGitDirs,
    db() {
      if (!db) {
        const loc = resolve();
        const opened = (opts.open ?? openHubDb)(loc.path, log);
        if (!opened) {
          throw new HubError('HUB_UNAVAILABLE', `No usable agent-hub database at ${loc.path} (missing, or another schema version). Start an agent with the agent-hub MCP server here, or rebuild agent-hub.`, { path: loc.path });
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
