/**
 * Put a set of finished files in a folder that is in use: dist/ is live, every
 * open agent session runs hooks from it. All files are written beside their
 * targets first and then renamed over them, so a reader finds the old file or
 * the new one, never none and never half of one. Anything else in the folder
 * (outputs of an older build) goes last.
 *
 * Windows refuses a rename while another process has the target open
 * (EPERM/EBUSY/EACCES), and hooks open these files all the time: retried.
 *
 * Runs under Node's type stripping: erasable TS only, no project imports.
 */
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface NewFile {
  name: string;
  contents: Uint8Array | string;
}

const RETRIES = 20;
const RETRY_WAIT_MS = 50;
const IN_USE = new Set(['EPERM', 'EBUSY', 'EACCES']);

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function renameWithRetry(from: string, to: string, rename: typeof renameSync): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (attempt > RETRIES || !IN_USE.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      sleepSync(RETRY_WAIT_MS);
    }
  }
}

export function replaceFiles(dir: string, files: readonly NewFile[], rename: typeof renameSync = renameSync): void {
  mkdirSync(dir, { recursive: true });
  const planned = files.map((f) => ({ ...f, to: path.join(dir, f.name), temp: path.join(dir, `${f.name}.${process.pid}.tmp`) }));
  try {
    for (const f of planned) writeFileSync(f.temp, f.contents);
    for (const f of planned) renameWithRetry(f.temp, f.to, rename);
  } finally {
    for (const f of planned) rmSync(f.temp, { force: true });
  }
  const keep = new Set(files.map((f) => f.name));
  for (const name of readdirSync(dir)) if (!keep.has(name)) rmSync(path.join(dir, name), { recursive: true, force: true });
}
