/**
 * Reading and replacing a harness settings file without losing anyone's
 * edits: the replacement is written to a temp file beside it and renamed over
 * it (never a half-written file), the old content is kept as `<file>.bak`,
 * and if the file changed on disk since we read it (a running Claude Code
 * saving a permission, say) we stop instead of overwriting that change.
 * "Changed" is a different mtime OR different content: a save within the
 * clock's resolution can leave the mtime as it was.
 * Windows can refuse a rename while another process has the file open
 * (EPERM/EBUSY): retried a few times before giving up.
 */
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { HubError } from '../../core/errors';

export interface FileSnapshot {
  text: string | null;
  /** null when the file doesn't exist. */
  mtimeMs: number | null;
}

export interface SettingsFs {
  read(file: string): FileSnapshot;
  /** Replace `file` with `text`; refuses if it no longer matches `seen`. */
  write(file: string, text: string, seen: FileSnapshot): void;
  /** Delete `file` (keeping a `.bak`); refuses if it no longer matches `seen`. */
  remove(file: string, seen: FileSnapshot): void;
}

const RENAME_RETRIES = 3;
const RETRY_WAIT_MS = 100;

function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function snapshot(file: string): FileSnapshot {
  const mtimeMs = mtimeOf(file);
  if (mtimeMs === null) return { text: null, mtimeMs: null };
  return { text: readFileSync(file, 'utf8'), mtimeMs };
}

function ensureUnchanged(file: string, seen: FileSnapshot): void {
  const now = snapshot(file);
  if (now.mtimeMs !== seen.mtimeMs || now.text !== seen.text) {
    throw new HubError('CONFLICT', `${file} changed while installing (another program saved it). Nothing more was written to it; re-run the command.`, { file });
  }
}

function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= RENAME_RETRIES || (code !== 'EPERM' && code !== 'EBUSY')) throw e;
      sleepSync(RETRY_WAIT_MS * (attempt + 1));
    }
  }
}

export const nodeSettingsFs: SettingsFs = {
  read: snapshot,
  write(file, text, seen) {
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, text, 'utf8');
    try {
      ensureUnchanged(file, seen);
      if (seen.text !== null) copyFileSync(file, `${file}.bak`);
      renameWithRetry(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  },
  remove(file, seen) {
    ensureUnchanged(file, seen);
    renameWithRetry(file, `${file}.bak`);
  },
};
