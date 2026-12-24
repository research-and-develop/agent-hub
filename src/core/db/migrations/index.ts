/**
 * The ordered migration list. Versions are contiguous from 1 and tracked in
 * `PRAGMA user_version`.
 *
 * SQL lives in .ts modules (not .sql files) so esbuild bundles it into the
 * single dist file with no loader config and no file I/O at startup.
 *
 * Append-only once released: a released migration is never edited — add the
 * next number instead. Before the first release, editing in place is fine.
 */
import { sql as m001 } from './001_init';
import { sql as m002 } from './002_harness';
import { sql as m003 } from './003_turn';
import { sql as m004 } from './004_project';
import { sql as m005 } from './005_server_build';
import { sql as m006 } from './006_names';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', sql: m001 },
  { version: 2, name: 'harness', sql: m002 },
  { version: 3, name: 'turn', sql: m003 },
  { version: 4, name: 'project', sql: m004 },
  { version: 5, name: 'server-build', sql: m005 },
  { version: 6, name: 'names', sql: m006 },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS.length;
