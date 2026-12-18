import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it } from 'vitest';

import { openHubDb, openTestHubDb } from '../db/open';
import { MESSAGE_WITH_SEQ_COLUMNS, SeqMessageRow, decodeRows } from '../db/rows';
import { seedAgent, seedMessage } from '../db/testSeed';
import { MessageSeq, newSessionId } from '../schemas';
import { advanceCursor, readCursor, rewindCursors, seqBefore } from './cursors';

const seq = (n: number) => MessageSeq.parse(n);
const rawCursor = (db: DatabaseSync, id: string, col: 'nudged_upto' | 'stop_held_upto') =>
  (db.prepare(`SELECT ${col} AS v FROM agents WHERE session_id = ?`).get(id) as { v: number | null }).v;

const open: DatabaseSync[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Two connections to one file: two hook processes of the same agent. */
function twoConnections(): [DatabaseSync, DatabaseSync] {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-cursors-'));
  dirs.push(dir);
  const file = path.join(dir, 'hub.db');
  const a = openHubDb(file);
  const b = openHubDb(file);
  open.push(a, b);
  return [a, b];
}

describe('readCursor', () => {
  it('a never-set cursor reads as 0; an unknown session as null', () => {
    const db = openTestHubDb();
    const me = seedAgent(db);
    expect(readCursor(db, me, 'nudged_upto')).toBe(0);
    expect(rawCursor(db, me, 'nudged_upto')).toBeNull();
    expect(readCursor(db, newSessionId(), 'nudged_upto')).toBeNull();
  });
});

describe('advanceCursor', () => {
  it('across two connections that read the same value, exactly one advance wins', () => {
    const [a, b] = twoConnections();
    const me = seedAgent(a);
    const seenA = readCursor(a, me, 'nudged_upto')!;
    const seenB = readCursor(b, me, 'nudged_upto')!;
    expect(advanceCursor(a, me, 'nudged_upto', seenA, seq(5))).toBe(true);
    expect(advanceCursor(b, me, 'nudged_upto', seenB, seq(7))).toBe(false);
    expect(readCursor(b, me, 'nudged_upto')).toBe(5);
  });

  it('never moves backwards or sideways, and the cursors are independent', () => {
    const db = openTestHubDb();
    const me = seedAgent(db);
    expect(advanceCursor(db, me, 'stop_held_upto', seq(0), seq(4))).toBe(true);
    expect(advanceCursor(db, me, 'stop_held_upto', seq(4), seq(4))).toBe(false);
    expect(advanceCursor(db, me, 'stop_held_upto', seq(4), seq(2))).toBe(false);
    expect(readCursor(db, me, 'stop_held_upto')).toBe(4);
    expect(readCursor(db, me, 'nudged_upto')).toBe(0);
  });

  it('a stale seen value loses, even when it was right earlier', () => {
    const db = openTestHubDb();
    const me = seedAgent(db);
    advanceCursor(db, me, 'nudged_upto', seq(0), seq(3));
    expect(advanceCursor(db, me, 'nudged_upto', seq(0), seq(9))).toBe(false);
  });

  it('an unknown session advances nothing', () => {
    const db = openTestHubDb();
    expect(advanceCursor(db, newSessionId(), 'nudged_upto', seq(0), seq(1))).toBe(false);
  });
});

describe('rewindCursors', () => {
  it('takes the min, leaves NULL alone, and touches only the named cursors', () => {
    const db = openTestHubDb();
    const me = seedAgent(db);
    advanceCursor(db, me, 'nudged_upto', seq(0), seq(10));
    rewindCursors(db, me, seq(4));
    expect(readCursor(db, me, 'nudged_upto')).toBe(4);
    expect(rawCursor(db, me, 'stop_held_upto')).toBeNull();
    rewindCursors(db, me, seq(8));
    expect(readCursor(db, me, 'nudged_upto')).toBe(4);

    advanceCursor(db, me, 'stop_held_upto', seq(0), seq(6));
    rewindCursors(db, me, seq(1), ['nudged_upto']);
    expect([readCursor(db, me, 'nudged_upto'), readCursor(db, me, 'stop_held_upto')]).toEqual([1, 6]);
  });

  it('seqBefore makes a message unhandled again, and stops at 0', () => {
    expect(seqBefore(seq(5))).toBe(4);
    expect(seqBefore(seq(0))).toBe(0);
  });
});

describe('message positions', () => {
  it('rowid AS seq decodes and grows with each message', () => {
    const db = openTestHubDb();
    const a = seedAgent(db);
    const b = seedAgent(db);
    const first = seedMessage(db, a, b);
    const second = seedMessage(db, b, a, { kind: 'question' });
    const rows = decodeRows(
      SeqMessageRow,
      db.prepare(`SELECT ${MESSAGE_WITH_SEQ_COLUMNS} FROM messages ORDER BY seq`).all(),
      'messages',
    );
    expect(rows.map((r) => [r.id, r.seq])).toEqual([
      [first.id, first.seq],
      [second.id, second.seq],
    ]);
    expect(second.seq).toBeGreaterThan(first.seq);
  });
});
