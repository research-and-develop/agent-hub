/**
 * Delivery cursors are `messages.rowid` values (src/core/messages/cursors.ts).
 * `messages` has no INTEGER PRIMARY KEY, so its rowids are renumbered by
 * VACUUM and lost by any rebuild of the table (create a copy, move rows,
 * drop, rename). Either would silently re-show or hide messages.
 *
 * - No VACUUM anywhere in src/ (code, not comments).
 * - No migration after 001 creates, drops or renames `messages`. Such a
 *   migration must map every cursor (agents.nudged_upto, stop_held_upto) to
 *   the new rowids in the same transaction; then extend this guard.
 */
import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '../core/db/migrations';
import { SRC, listTsFiles, readCode, rel } from './sourceFiles';

const VACUUM = /\bVACUUM\b/i;
const name = String.raw`["\`\[]?messages["\`\]]?`;
const REBUILDS_MESSAGES = [
  new RegExp(String.raw`\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\w+\.)?${name}(?=[\s(;]|$)`, 'i'),
  new RegExp(String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:\w+\.)?${name}(?=[\s;]|$)`, 'i'),
  new RegExp(String.raw`\bALTER\s+TABLE\s+(?:\w+\.)?${name}\s+RENAME\s+TO\b`, 'i'),
  new RegExp(String.raw`\bRENAME\s+TO\s+${name}(?=[\s;]|$)`, 'i'),
];

const stripSqlComments = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const rebuildsMessages = (sql: string) => REBUILDS_MESSAGES.some((re) => re.test(stripSqlComments(sql)));

// This guard's own file names the banned words in code (its patterns).
const files = listTsFiles(SRC).filter((f) => rel(f) !== 'src/guards/no-vacuum.test.ts');

describe('message rowids stay stable (delivery cursors depend on them)', () => {
  it.each(files.map((f) => [rel(f), f]))('no VACUUM in %s', (_rel, file) => {
    const lines = readCode(file).split('\n');
    const hits = lines.flatMap((line, i) => (VACUUM.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(hits, 'VACUUM renumbers messages.rowid and breaks delivery cursors').toEqual([]);
  });

  it.each(MIGRATIONS.filter((m) => m.version > 1).map((m) => [`${m.version}_${m.name}`, m.sql]))(
    'migration %s does not rebuild messages',
    (_label, sql) => {
      expect(rebuildsMessages(sql), 'a migration that rebuilds messages must map the cursors to the new rowids').toBe(false);
    },
  );
});

describe('the rebuild detector', () => {
  it.each([
    'CREATE TABLE messages (id TEXT) STRICT;',
    'create table if not exists "messages"(id TEXT);',
    'CREATE TEMP TABLE messages (x);',
    'DROP TABLE messages;',
    'DROP TABLE IF EXISTS main.messages',
    'ALTER TABLE messages RENAME TO messages_old;',
    'ALTER TABLE messages_new RENAME TO messages;',
    'ALTER TABLE "messages_new" RENAME TO [messages]',
  ])('flags %j', (sql) => {
    expect(rebuildsMessages(sql)).toBe(true);
  });

  it.each([
    'ALTER TABLE messages ADD COLUMN x INTEGER;',
    'ALTER TABLE messages RENAME COLUMN body TO text;',
    'CREATE TABLE messages_archive (id TEXT);',
    'CREATE INDEX messages_x_idx ON messages (x);',
    'DROP TABLE message_drafts;',
    '-- DROP TABLE messages; (a comment)',
  ])('allows %j', (sql) => {
    expect(rebuildsMessages(sql)).toBe(false);
  });
});
