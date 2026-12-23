/** The pipe: framing, and dist/mcp.js's entry as a real child process. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { buildSync } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';

import { createLogger } from '../../core/log';
import { createLineReader, serveStdio } from './stdio';

describe('createLineReader', () => {
  function read(chunks: (string | Buffer)[], max?: number) {
    const lines: string[] = [];
    const onOversize = vi.fn();
    const push = createLineReader((l) => lines.push(l), onOversize, max);
    for (const c of chunks) push(Buffer.from(c));
    return { lines, oversized: onOversize.mock.calls.length };
  }

  it.each<[string, (string | Buffer)[], string[]]>([
    ['several lines in one chunk', ['a\nb\n'], ['a', 'b']],
    ['a line over several chunks', ['a', 'b', 'c\n'], ['abc']],
    ['CRLF and empty lines', ['a\r\n\r\n\nb\r\n'], ['a', 'b']],
    ['no newline yet: nothing', ['a\nb'], ['a']],
    ['U+2028 is no line end', ['a\u2028b\n'], ['a\u2028b']],
  ])('%s', (_name, chunks, expected) => expect(read(chunks).lines).toEqual(expected));

  it('a character split between two chunks survives', () => {
    const bytes = Buffer.from('"Привет 👋"\n');
    for (let cut = 1; cut < bytes.length; cut++) {
      expect(read([bytes.subarray(0, cut), bytes.subarray(cut)]).lines).toEqual(['"Привет 👋"']);
    }
  });

  it('drops an oversized line once, and reads on after it', () => {
    expect(read(['x'.repeat(8), 'x'.repeat(8), 'x'.repeat(8), 'tail\nnext\n'], 10)).toEqual({ lines: ['next'], oversized: 1 });
  });
});

describe('serveStdio', () => {
  function serve() {
    const input = new PassThrough();
    const output = new PassThrough();
    const onGone = vi.fn();
    const logs: string[] = [];
    const log = createLogger('test', { level: 'debug', sink: (l) => logs.push(l) });
    const server = { handle: async (m: unknown) => (m === 'quiet' ? null : ({ jsonrpc: '2.0', id: 1, result: { m } } as const)) };
    serveStdio(server, log, onGone, { input, output });
    return { input, output, onGone, logs };
  }

  it('answers one line per message, stays silent when there is no answer, and survives junk', async () => {
    const { input, output, logs } = serve();
    input.write('not json\n"quiet"\n"a\\nb"\n');
    const [chunk] = (await once(output, 'data')) as [Buffer];
    expect(chunk.toString()).toBe('{"jsonrpc":"2.0","id":1,"result":{"m":"a\\nb"}}\n');
    expect(logs.join()).toContain('not JSON');
    expect(logs.join()).not.toContain('not json');
  });

  it.each(['input', 'output'] as const)('ends the session when the client is gone (%s)', async (side) => {
    const s = serve();
    if (side === 'input') s.input.destroy();
    else s.output.destroy(new Error('EPIPE'));
    await vi.waitFor(() => expect(s.onGone).toHaveBeenCalled());
  });
});

describe('the server process', () => {
  it('speaks only protocol on stdout, and exits when stdin closes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-stdio-'));
    try {
      const outfile = path.join(dir, 'mcp.mjs');
      buildSync({ entryPoints: [fileURLToPath(new URL('../index.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile, logLevel: 'silent' });
      const child = spawn(process.execPath, [outfile], { cwd: dir, env: { ...process.env, AGENT_HUB_DB: path.join(dir, 'hub.db') } });
      let out = '';
      child.stdout.on('data', (c: Buffer) => (out += c.toString()));
      const exited = once(child, 'exit');
      const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.355' } } });
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/call', params: { name: 'hub_status', arguments: {} } });
      await vi.waitFor(() => expect(out.split('\n')).toHaveLength(3), { timeout: 10_000 });
      child.stdin.end();
      expect(await exited).toEqual([0, null]);
      const [hello, status] = out.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { content?: { text: string }[] } });
      expect(hello).toMatchObject({ id: 1, result: { serverInfo: { name: 'agent-hub' } } });
      expect(status?.result.content?.[0]?.text).toContain('"liveAgents": 1');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 20_000);
});
