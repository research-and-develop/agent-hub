/** R1: retention deletes only what is over, in small transactions, once an hour per hub. */
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedAgent, seedClaim, seedMessage } from '../db/testSeed';
import { DAY_MS } from '../retention';
import { sharedHub } from '../testContext';
import { PRUNE_EVERY_MS, TX_BUDGET_MS, pruneOld, type PruneOptions } from './prune';

let hub = sharedHub();
const NOW = 100 * DAY_MS;
const OLD = NOW - 40 * DAY_MS;
beforeEach(() => {
  hub.clock.t = NOW;
});
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

const count = (db: DatabaseSync, table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
const fkClean = (db: DatabaseSync) => expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
/** Fresh hub with its throttle row due. */
function setup() {
  const ctx = hub.agent();
  const db = ctx.db();
  return { ctx, db };
}
const opts = (over: Partial<PruneOptions> = {}): PruneOptions => ({ retentionDays: 30, yieldFn: async () => undefined, ...over });

describe('what is kept', () => {
  it('live sessions, their unreleased claims and protected threads survive; the rest goes', async () => {
    const { ctx, db } = setup();
    const live = seedAgent(db, { name: 'live', at: OLD });
    const gone = seedAgent(db, { name: 'gone', at: OLD, endedAt: OLD + 1 });
    const gone2 = seedAgent(db, { name: 'gone2', at: OLD, endedAt: OLD + 1 });
    seedClaim(db, live, { at: OLD, expiresAt: NOW + DAY_MS }); // unreleased, live holder
    seedClaim(db, gone, { target: 'src/b.ts', at: OLD, releasedAt: OLD + 2 }); // old, released
    const keepQuestion = seedMessage(db, gone, live, { kind: 'question', at: OLD }); // open question to a live agent
    db.prepare('UPDATE messages SET wait_until = :w WHERE id = :id').run({ w: OLD + 1, id: keepQuestion.id }); // wait ran out: still kept (live recipient)
    const keepUnread = seedMessage(db, gone, live, { at: OLD }); // unread notice to a live agent
    const waiting = seedMessage(db, live, gone2, { kind: 'question', at: OLD }); // to an ended agent, but still waiting
    db.prepare('UPDATE messages SET wait_until = :w WHERE id = :id').run({ w: NOW + 60_000, id: waiting.id });
    const readOld = seedMessage(db, gone2, gone, { at: OLD });
    db.prepare('UPDATE messages SET read_at = :t WHERE id = :id').run({ t: OLD + 5, id: readOld.id });
    const closedOld = seedMessage(db, gone, gone2, { kind: 'question', at: OLD });
    db.prepare("UPDATE messages SET closed_at = :t, closed_reason = 'answered' WHERE id = :id").run({ t: OLD + 5, id: closedOld.id });
    seedMessage(db, gone, live, { at: NOW - 1000 }); // newest message: holds max(rowid)

    const r = await pruneOld(ctx, opts());
    expect(r).toMatchObject({ ran: true, done: true });
    const ids = db.prepare('SELECT id FROM messages ORDER BY rowid').all().map((m) => m.id);
    expect(ids).toContain(keepQuestion.id);
    expect(ids).toContain(keepUnread.id);
    expect(ids).toContain(waiting.id);
    expect(ids).not.toContain(readOld.id);
    expect(ids).not.toContain(closedOld.id);
    expect(db.prepare('SELECT count(*) AS n FROM claims WHERE released_at IS NULL').get()?.n).toBe(1);
    expect(count(db, 'claims')).toBe(1);
    const agents = db.prepare('SELECT name FROM agents ORDER BY name').all().map((a) => a.name);
    expect(agents).toEqual(['gone', 'gone2', 'live']); // still referenced by kept messages
    fkClean(db);
  });

  it('the thread holding max(rowid) survives even when expired', async () => {
    const { ctx, db } = setup();
    const a = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    const b = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    seedMessage(db, a, b, { at: OLD });
    const newest = seedMessage(db, a, b, { at: OLD + 10 });
    db.prepare('UPDATE messages SET read_at = :t').run({ t: OLD + 20 });
    await pruneOld(ctx, opts());
    expect(db.prepare('SELECT id FROM messages').all().map((m) => m.id)).toEqual([newest.id]);
  });

  it('the names a session had before go with it', async () => {
    const { ctx, db } = setup();
    const former = db.prepare('INSERT INTO former_names (name, session_id) VALUES (?, ?)');
    former.run('was-gone', seedAgent(db, { name: 'gone', at: OLD, endedAt: OLD + 1 }));
    former.run('was-live', seedAgent(db, { name: 'live', at: OLD }));
    await pruneOld(ctx, opts());
    expect(db.prepare('SELECT name FROM former_names').all().map((r) => r.name)).toEqual(['was-live']);
    fkClean(db);
  });

  it('an ended session that did nothing goes after a day; one with a thread stays for the retention period', async () => {
    const { ctx, db } = setup();
    seedAgent(db, { name: 'quiet', at: NOW - 3 * DAY_MS, endedAt: NOW - 2 * DAY_MS });
    seedAgent(db, { name: 'recent', at: NOW - DAY_MS, endedAt: NOW - DAY_MS + 60_000 });
    const talker = seedAgent(db, { name: 'talker', at: NOW - 3 * DAY_MS, endedAt: NOW - 2 * DAY_MS });
    const peer = seedAgent(db, { name: 'peer', at: NOW - 3 * DAY_MS, endedAt: NOW - 2 * DAY_MS });
    seedMessage(db, talker, peer, { at: NOW - 2 * DAY_MS - 1000 });
    seedMessage(db, seedAgent(db, { name: 'host-a' }), seedAgent(db, { name: 'host-b' }), { at: NOW - 1000 }); // max(rowid) elsewhere
    await pruneOld(ctx, opts());
    expect(db.prepare('SELECT name FROM agents ORDER BY name').all().map((a) => a.name)).toEqual(['host-a', 'host-b', 'peer', 'recent', 'talker']);
  });
});

describe('budgets', () => {
  it('1200 old threads: several transactions, each within its budget, all but the newest gone, FKs clean between', async () => {
    const { ctx, db } = setup();
    const a = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    const b = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    for (let i = 0; i < 1200; i++) seedMessage(db, a, b, { at: OLD + i });
    let t = 0;
    const clock = () => (t += 10); // every budget check costs 10 ms
    const spans: number[] = [];
    let txStart = 0;
    const r = await pruneOld(
      ctx,
      opts({
        clock: () => {
          const now = clock();
          if (txStart === 0) txStart = now;
          return now;
        },
        yieldFn: async () => {
          spans.push(t - txStart);
          txStart = 0;
          fkClean(db);
        },
      }),
    );
    expect(r.done).toBe(true);
    expect(r.transactions).toBeGreaterThanOrEqual(3);
    for (const span of spans) expect(span).toBeLessThanOrEqual(TX_BUDGET_MS + 20);
    expect(count(db, 'messages')).toBe(1);
    fkClean(db);
  });
});

describe('throttle', () => {
  it('a second run within the hour does nothing and takes no lock; a clock moved back runs again', async () => {
    const { ctx, db } = setup();
    expect((await pruneOld(ctx, opts())).ran).toBe(true);
    const seen: string[] = [];
    const exec = db.exec.bind(db);
    db.exec = (sql: string) => {
      seen.push(sql);
      exec(sql);
    };
    hub.clock.advance(PRUNE_EVERY_MS - 1);
    expect((await pruneOld(ctx, opts())).ran).toBe(false);
    expect(seen.filter((s) => /\bBEGIN\b/i.test(s))).toEqual([]);
    hub.clock.t = NOW - DAY_MS; // the clock went backwards: the stored time is in the future
    expect((await pruneOld(ctx, opts())).ran).toBe(true);
  });

  it('two servers interleaved on two connections: one runs, each row is deleted once', async () => {
    const { db } = setup();
    const a = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    const b = seedAgent(db, { at: OLD, endedAt: OLD + 1 });
    for (let i = 0; i < 300; i++) seedMessage(db, a, b, { at: OLD + i });
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    let t = 0;
    const slow = { clock: () => (t += 30), yieldFn: tick };
    const [x, y] = await Promise.all([pruneOld(hub.agent(), opts(slow)), pruneOld(hub.agent(), opts(slow))]);
    expect([x.ran, y.ran].sort()).toEqual([false, true]);
    expect(x.messages + y.messages).toBe(299);
    expect(count(db, 'messages')).toBe(1);
  });
});
