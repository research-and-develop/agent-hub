/**
 * The stdio transport: one JSON message per line, UTF-8, in on stdin and out
 * on stdout. The only file in src/mcp that touches stdout (guard:
 * no-stdout.test.ts); everything else logs to stderr.
 */
import type { Logger } from '../../core/log';
import type { McpServer } from './server';

/** No hub message comes near this (bodies stop at 8000 characters). */
export const MAX_LINE_BYTES = 10 * 1024 * 1024;

const NEWLINE = 0x0a;

/**
 * Bytes in, whole lines out. It splits bytes, not text, because a chunk may end
 * inside a character; and only at LF, because U+2028 may stand unescaped inside
 * JSON. A line over `max` is dropped up to its end, so memory stays bounded and
 * the lines after it still arrive.
 */
export function createLineReader(onLine: (line: string) => void, onOversize: () => void, max = MAX_LINE_BYTES) {
  let parts: Buffer[] = [];
  let size = 0;
  let skipping = false;

  const take = (bytes: Buffer) => {
    if (skipping) return;
    size += bytes.length;
    if (size > max) {
      skipping = true;
      parts = [];
      onOversize();
    } else if (bytes.length) parts.push(bytes);
  };

  return (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, start)) {
      take(chunk.subarray(start, end));
      const line = skipping ? '' : Buffer.concat(parts).toString('utf8').trim();
      parts = [];
      size = 0;
      skipping = false;
      start = end + 1;
      if (line) onLine(line);
    }
    take(chunk.subarray(start));
  };
}

export interface StdioStreams {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/** Serve until the client goes away; `onGone` runs when either pipe closes. */
export function serveStdio(
  server: McpServer,
  log: Logger,
  onGone: () => void,
  { input, output }: StdioStreams = { input: process.stdin, output: process.stdout },
): void {
  const onLine = (line: string) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      log.warn('ignored a line that is not JSON', { length: line.length });
      return;
    }
    // Not awaited: requests run side by side (see McpServer.handle).
    server.handle(message).then(
      (response) => {
        if (response) output.write(JSON.stringify(response) + '\n');
      },
      (e: unknown) => log.error('could not answer a message', { error: e instanceof Error ? e.message : String(e) }),
    );
  };
  const read = createLineReader(onLine, () => log.warn('ignored an oversized message', { maxBytes: MAX_LINE_BYTES }));

  input.on('data', (chunk: Buffer | string) => read(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
  input.on('error', (e) => log.warn('reading from the client failed', { error: e.message }));
  input.on('close', onGone);
  // The client died with an answer on its way (EPIPE): end the session, don't crash.
  output.on('error', onGone);
}
