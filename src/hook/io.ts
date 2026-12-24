/**
 * The only hook file that touches the process's stdin, stdout and stderr.
 * stdout is the hook's answer to its harness: exactly one JSON object, or
 * nothing. stderr carries log lines, held until the end (`heldStderr`), so
 * that when a hook wakes its agent (exit 2) stderr is exactly the wake text.
 */
import { writeSync } from 'node:fs';

export interface HookIo {
  /** All of stdin as bytes (empty when stdin is a terminal). */
  readAll(): Promise<Buffer>;
  /** The answer: written once, as one line. */
  write(json: string): void;
}

export const processHookIo: HookIo = {
  async readAll() {
    if (process.stdin.isTTY) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    return Buffer.concat(chunks);
  },
  write(json) {
    process.stdout.write(json + '\n');
  },
};

/** For a check before anything else runs: the answer, if there is one, written synchronously; then exit 0. */
export function answerAndExit(json: string | null): never {
  if (json !== null) writeSync(1, json + '\n');
  process.exit(0);
}

/** At most this many log lines are kept for the end of a (long-running) hook. */
export const HELD_LOG_LINES = 200;

/** A log sink that holds lines; `flush` writes them to stderr, a wake drops them. */
export function heldStderr(max = HELD_LOG_LINES) {
  const lines: string[] = [];
  return {
    sink(line: string) {
      if (lines.length < max) lines.push(line);
    },
    flush() {
      for (const line of lines) writeSync(2, line + '\n');
      lines.length = 0;
    },
  };
}

/** The wake text, alone on stderr, written synchronously before the exit. */
export function writeWake(text: string): void {
  writeSync(2, text.endsWith('\n') ? text : text + '\n');
}
