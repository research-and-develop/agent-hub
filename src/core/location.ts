/**
 * Where the hub database lives: one file for the whole machine.
 *
 *   Windows: %LOCALAPPDATA%\agent-hub\hub.db (never roamed or synced by
 *            OneDrive, unlike the profile folder; LOCALAPPDATA unset →
 *            <home>\AppData\Local)
 *   other:   ~/.agent-hub/hub.db
 *
 * AGENT_HUB_DB overrides it (relative to the cwd); ":memory:" gives a private
 * in-memory hub (tests only). Git dirs no longer decide the file: they give a
 * session its project (core/project.ts).
 */
import os from 'node:os';
import path from 'node:path';

export const HUB_DB_FILENAME = 'hub.db';
/** The per-repo file of builds before the machine-wide hub: `<git common dir>/agent-hub.db`. */
export const LEGACY_HUB_DB_FILENAME = 'agent-hub.db';

export interface HubLocation {
  path: string;
  source: 'env' | 'machine';
}

export interface LocationOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Defaults to this process's; tests pass another to cover both layouts. */
  platform?: NodeJS.Platform;
  homedir?: () => string;
}

/** The folder of the machine-wide hub file. */
export function machineHubDir(opts: Omit<LocationOptions, 'cwd'>): string {
  const homedir = opts.homedir ?? os.homedir;
  if ((opts.platform ?? process.platform) === 'win32') {
    const local = opts.env.LOCALAPPDATA?.trim() || path.win32.join(homedir(), 'AppData', 'Local');
    return path.win32.join(local, 'agent-hub');
  }
  return path.posix.join(homedir(), '.agent-hub');
}

export function resolveHubLocation(opts: LocationOptions): HubLocation {
  const override = opts.env.AGENT_HUB_DB?.trim();
  if (override === ':memory:') return { path: override, source: 'env' };
  if (override) return { path: path.resolve(opts.cwd, override), source: 'env' };
  const dir = machineHubDir(opts);
  const join = (opts.platform ?? process.platform) === 'win32' ? path.win32.join : path.posix.join;
  return { path: join(dir, HUB_DB_FILENAME), source: 'machine' };
}

/**
 * Why a hub file at this path may misbehave, or null. WAL keeps its shared
 * memory beside the file and needs it local: a network share or a folder a
 * sync client rewrites breaks locking between agents.
 */
export function hubPathWarning(file: string): string | null {
  if (file === ':memory:') return null;
  const unc = /^\\\\(?![?.]\\[a-z]:)/i.test(file) || /^\\\\\?\\UNC\\/i.test(file) || file.startsWith('//');
  if (unc) return `the hub file ${file} is on a network share; SQLite's WAL needs a local disk. Set AGENT_HUB_DB to a local path.`;
  if (/[\\/]OneDrive( - [^\\/]*)?[\\/]/i.test(file)) {
    return `the hub file ${file} is inside a OneDrive folder, whose sync can break SQLite's locking. Set AGENT_HUB_DB to a path outside it.`;
  }
  return null;
}
