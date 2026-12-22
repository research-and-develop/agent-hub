/** A read-only snapshot of the hub — backs `hub status` and the `hub_status` tool. */
import type { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import { decodeRow } from './db/rows';
import { schemaVersion } from './db/migrate';
import { EpochMs } from './schemas';

const Counts = z.object({
  live_agents: z.int().nonnegative(),
  live_projects: z.int().nonnegative(),
  active_claims: z.int().nonnegative(),
  unread_messages: z.int().nonnegative(),
});

export interface HubStatus {
  dbPath: string;
  schemaVersion: number;
  liveAgents: number;
  /** Distinct projects among live agents (sessions outside any repo don't count). */
  liveProjects: number;
  activeClaims: number;
  unreadMessages: number;
  /** Days ended sessions, released claims and quiet threads are kept (core/retention.ts). */
  retentionDays: number;
}

export function readHubStatus(db: DatabaseSync, dbPath: string, now: EpochMs, retentionDays: number): HubStatus {
  const counts = decodeRow(
    Counts,
    db
      .prepare(
        `SELECT
           (SELECT count(*) FROM agents WHERE ended_at IS NULL) AS live_agents,
           (SELECT count(DISTINCT project) FROM agents WHERE ended_at IS NULL) AS live_projects,
           (SELECT count(*) FROM claims WHERE released_at IS NULL AND expires_at > :now) AS active_claims,
           (SELECT count(*) FROM messages WHERE read_at IS NULL AND closed_at IS NULL) AS unread_messages`,
      )
      .get({ now: EpochMs.parse(now) }),
    'status counts',
  );
  return {
    dbPath,
    schemaVersion: schemaVersion(db),
    liveAgents: counts.live_agents,
    liveProjects: counts.live_projects,
    activeClaims: counts.active_claims,
    unreadMessages: counts.unread_messages,
    retentionDays,
  };
}
