import { describe, expect, it } from 'vitest';

import { HubError } from '../errors';
import { readHubStatus } from '../status';
import { EpochMs } from '../schemas';
import { openTestHubDb } from './open';
import { AgentRow, ClaimRow, decodeRow, decodeRows } from './rows';
import { seedAgent, seedClaim } from './testSeed';

describe('row decoding', () => {
  it('decodes node:sqlite null-prototype rows into branded domain values', () => {
    const db = openTestHubDb();
    const id = seedAgent(db, { name: 'public-api', task: 'splitting listForApiFeed.ts' });
    const raw = db.prepare('SELECT * FROM agents WHERE session_id = ?').get(id);
    expect(Object.getPrototypeOf(raw)).toBeNull();
    const row = decodeRow(AgentRow, raw, 'agents');
    expect(row).toMatchObject({ session_id: id, name: 'public-api', kind: 'claude-code', ended_at: null, delivery: 'pull' });
  });

  it('decodes the stored canonical target key back into the target object', () => {
    const db = openTestHubDb();
    const s = seedAgent(db);
    seedClaim(db, s, { target: '.\\src\\lib\\comms\\' });
    seedClaim(db, s, { target: 'res:port/3543' });
    const rows = decodeRows(ClaimRow, db.prepare('SELECT * FROM claims ORDER BY target_key').all(), 'claims');
    expect(rows.map((r) => r.target_key)).toEqual([
      { kind: 'resource', resource: 'port', name: '3543' },
      { kind: 'dir', path: 'src/lib/comms' },
    ]);
    expect(rows.map((r) => r.target_path)).toEqual([null, 'src/lib/comms']);
  });

  it('a row breaking its schema is INTERNAL and names the table', () => {
    const db = openTestHubDb();
    const s = seedAgent(db);
    db.prepare("UPDATE agents SET task = 'two\nlines' WHERE session_id = ?").run(s);
    try {
      decodeRow(AgentRow, db.prepare('SELECT * FROM agents').get(), 'agents');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HubError);
      expect((e as HubError).code).toBe('INTERNAL');
      expect((e as HubError).message).toContain('"agents"');
    }
  });
});

describe('readHubStatus', () => {
  it('counts live agents, unexpired unreleased claims and unread messages', () => {
    const db = openTestHubDb();
    const live = seedAgent(db);
    const ended = seedAgent(db, { endedAt: 2_000 });
    seedClaim(db, live, { target: 'src/a.ts', expiresAt: 10_000 });
    seedClaim(db, live, { target: 'src/b.ts', expiresAt: 4_000 }); // expired at now=5000
    seedClaim(db, live, { target: 'src/c.ts', expiresAt: 10_000, releasedAt: 3_000 });
    db.prepare(
      `INSERT INTO messages (id, thread_id, from_session, to_session, kind, body, created_at)
       VALUES ('m1', 't1', :from, :to, 'notice', 'hi', 1)`,
    ).run({ from: ended, to: live });

    const status = readHubStatus(db, ':memory:', EpochMs.parse(5_000), 30);
    expect(status).toMatchObject({ liveAgents: 1, liveProjects: 0, activeClaims: 1, unreadMessages: 1, retentionDays: 30 });
  });
});
