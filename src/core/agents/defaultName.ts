/**
 * Default names for sessions that join without `hub_register`:
 * `<folder-slug>-<n>`, where the folder is the project's repo (every
 * worktree of one repo shares it) or, outside a repo, the cwd's folder;
 * `agent-<n>` when nothing usable is left of it.
 *
 * `n` is the lowest number whose name no session holds: not a live one, and
 * not one ended less than `RECENTLY_ENDED_MS` ago, so a session swept during
 * laptop sleep usually gets its name back. A name such a session was renamed
 * from counts as held too: it still leads there (`formerNames.ts`). The
 * caller's own row never counts against it, and neither do rows of its own
 * harness process (an MCP server restarted inside one Claude Code process
 * keeps its name). Chosen inside the write transaction that sets the name:
 * writers are serialised, so no retry loop.
 */
import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

import { z } from '../z';

import type { SessionHarness } from '../context';
import { decodeRows } from '../db/rows';
import { nameSlug, projectDisplayName } from '../project';
import { AgentName, type EpochMs, type ProjectId, type SessionId } from '../schemas';
import { RECENTLY_ENDED_MS } from './harness';

export const DEFAULT_NAME_FALLBACK = 'agent';
/** AgentName's length limit. */
export const NAME_MAX = 48;

/** The folder a default name is made from. */
export function defaultNameStem(project: ProjectId | null, cwd: string): string {
  return project !== null ? projectDisplayName(project) : path.basename(path.resolve(cwd));
}

/** `<slug>-<n>`, the slug cut so the whole name fits. */
export function defaultName(stem: string, n: number): AgentName {
  const suffix = `-${n}`;
  return AgentName.parse(`${nameSlug(stem, NAME_MAX - suffix.length) || DEFAULT_NAME_FALLBACK}${suffix}`);
}

const Held = z.object({ name: AgentName });

export interface NameChooser {
  stem: string;
  now: EpochMs;
  /** The registering session's own row, when it has one (a revive). */
  self: SessionId | null;
  harness: Pick<SessionHarness, 'kind' | 'pid'> | null;
}

/** Inside a write transaction: the lowest free default name. */
export function chooseDefaultName(db: DatabaseSync, c: NameChooser): AgentName {
  const rows = db
    .prepare(
      `WITH holders AS (
         SELECT session_id, name FROM agents
         WHERE (ended_at IS NULL OR ended_at > :since) AND session_id IS NOT :self
           AND NOT (ended_at IS NOT NULL AND harness IS :kind AND harness_pid IS :pid AND :pid IS NOT NULL))
       SELECT name FROM holders
       UNION SELECT f.name FROM former_names f JOIN holders h ON h.session_id = f.session_id`,
    )
    .all({ since: c.now - RECENTLY_ENDED_MS, self: c.self, kind: c.harness?.kind ?? null, pid: c.harness?.pid ?? null });
  const held = new Set(decodeRows(Held, rows, 'agents').map((r) => r.name));
  for (let n = 1; ; n++) {
    const name = defaultName(c.stem, n);
    if (!held.has(name)) return name;
  }
}
