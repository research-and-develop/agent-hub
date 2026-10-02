/**
 * Where the hub database lives.
 *
 * Default: `<git common dir>/agent-hub.db` — one hub per repository, never
 * committed, and the same file for every worktree of that repo (worktrees
 * share the common dir). AGENT_HUB_DB overrides it (tests, unusual layouts);
 * the value ":memory:" gives a private in-memory hub (tests only).
 */
import path from 'node:path';

import { gitCommonDir } from './git';

export const HUB_DB_FILENAME = 'agent-hub.db';

export interface HubLocation {
  path: string;
  source: 'env' | 'git';
}

export function resolveHubLocation(opts: { cwd: string; env: NodeJS.ProcessEnv }): HubLocation {
  const override = opts.env.AGENT_HUB_DB?.trim();
  if (override === ':memory:') return { path: override, source: 'env' };
  if (override) return { path: path.resolve(opts.cwd, override), source: 'env' };
  return { path: path.join(gitCommonDir(opts.cwd), HUB_DB_FILENAME), source: 'git' };
}
