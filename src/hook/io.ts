/**
 * The only hook file that touches the process's stdin and stdout. stdout is
 * the hook's answer to its harness: exactly one JSON object, or nothing.
 */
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
