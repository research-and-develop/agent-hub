import { describe, expect, it } from 'vitest';

import { createLogger } from '../../core/log';
import type { CallToolResult, ClientInfo, ToolCall } from './messages';
import { createMcpServer, type McpTool } from './server';

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] });
const tool = (name: string, call: McpTool['call']): [string, McpTool] => [
  name,
  { listing: () => ({ name, title: name, description: 'd', inputSchema: { type: 'object' } }), call },
];

function setup(onInitialized: (c: ClientInfo | null) => void = () => {}) {
  const logs: string[] = [];
  let finish = () => {};
  const calls: ToolCall[] = [];
  const server = createMcpServer({
    name: 'hub',
    version: '1',
    instructions: 'be nice',
    log: createLogger('test', { level: 'debug', sink: (l) => logs.push(l) }),
    tools: (client) =>
      new Map([
        tool('echo', async (args, call) => {
          calls.push(call);
          return text(JSON.stringify(args));
        }),
        tool('slow', (_args, call) => {
          calls.push(call);
          return new Promise((resolve) => (finish = () => resolve(text('done'))));
        }),
        tool('broken', () => Promise.reject(new Error('secret: hunter2'))),
        ...(client?.name === 'special' ? [tool('extra', async () => text('for you'))] : []),
      ]),
    onInitialized,
  });
  const request = (method: string, params?: unknown, id: string | number = 1) => server.handle({ jsonrpc: '2.0', id, method, params });
  return { server, request, logs, calls, finish: () => finish() };
}

describe('handshake', () => {
  it.each([
    ['2025-11-25', '2025-11-25'],
    ['2025-06-18', '2025-06-18'],
    ['2024-11-05', '2024-11-05'],
    ['2026-07-28', '2025-11-25'],
    [undefined, '2025-11-25'],
  ])('a client asking for %s gets %s', async (wanted, got) => {
    expect(await setup().request('initialize', { protocolVersion: wanted })).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: got, capabilities: { tools: {} }, serverInfo: { name: 'hub', version: '1' }, instructions: 'be nice' },
    });
  });

  it('reports the client once the handshake is done, and null for one that did not introduce itself', async () => {
    const seen: (ClientInfo | null)[] = [];
    const { server, request } = setup((c) => seen.push(c));
    await request('initialize', { clientInfo: { name: 'codex', version: '2', title: 'x' } });
    expect(seen).toEqual([]);
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    await request('initialize', { clientInfo: 'nonsense' });
    await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(seen).toEqual([{ name: 'codex', version: '2' }, null]);
  });

  it('a failing handshake hook is logged, and the server goes on', async () => {
    const { server, request, logs } = setup(() => {
      throw new Error('no db');
    });
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(logs.join()).toContain('no db');
    expect(await request('ping')).toMatchObject({ result: {} });
  });

  // Not only a missing feature: a Codex that gets 2026-07-28 runs several sessions through ONE server process
  // (Codex plan, C1 and E4), and the hub's "one process, one session" would break without a word.
  it('refuses server/discover, so a client of revision 2026-07-28 falls back to initialize and keeps one process per session', async () => {
    expect(await setup().request('server/discover', { _meta: {} })).toMatchObject({ error: { code: -32601 } });
  });
});

describe('tools', () => {
  it('passes the raw arguments on; none at all is an empty object', async () => {
    const { request } = setup();
    expect(await request('tools/call', { name: 'echo', arguments: { a: 1 }, _meta: { progressToken: 1 } })).toMatchObject({ result: text('{"a":1}') });
    expect(await request('tools/call', { name: 'echo' })).toMatchObject({ result: text('{}') });
  });

  const THREAD = '01a2a3cc-b807-7d51-89cb-e19a09818181';
  const ROOT = '01a2a3cc-b654-7181-b700-127426728eaa';
  it.each([
    ['all three', { threadId: THREAD, sessionId: ROOT, callId: 'x3', progressToken: 1 }, { threadId: THREAD, sessionId: ROOT, callId: 'x3' }],
    ['a field that is no thread id', { threadId: 'nonsense', sessionId: ROOT, callId: 7 }, { sessionId: ROOT }],
    ['not an object', 'nonsense', {}],
    ['none', undefined, {}],
  ])('hands a tool what _meta says about the caller: %s', async (_name, _meta, meta) => {
    const { request, calls } = setup();
    expect(await request('tools/call', { name: 'echo', arguments: {}, _meta })).toMatchObject({ result: text('{}') });
    expect(JSON.parse(JSON.stringify(calls[0]?.meta))).toEqual(meta);
  });

  it('the list and the calls depend on the client', async () => {
    const { request } = setup();
    const names = async () => ((await request('tools/list')) as unknown as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    expect(await names()).not.toContain('extra');
    expect(await request('tools/call', { name: 'extra' })).toMatchObject({ error: { code: -32602 } });
    await request('initialize', { clientInfo: { name: 'special', version: '1' } });
    expect(await names()).toContain('extra');
    expect(await request('tools/call', { name: 'extra' })).toMatchObject({ result: text('for you') });
  });

  it.each([
    ['an unknown tool', { name: 'nope' }, 'Unknown tool: nope'],
    ['an inherited name', { name: 'constructor' }, 'Unknown tool: constructor'],
    ['no name', {}, 'Invalid tools/call params'],
    ['no params', undefined, 'Invalid tools/call params'],
  ])('%s is INVALID_PARAMS', async (_name, params, message) => {
    expect(await setup().request('tools/call', params)).toMatchObject({ error: { code: -32602, message: expect.stringContaining(message) } });
  });

  it('an unexpected failure is logged, never echoed', async () => {
    const { request, logs } = setup();
    const response = await request('tools/call', { name: 'broken' });
    expect(response).toMatchObject({ error: { code: -32603 } });
    expect(JSON.stringify(response)).not.toContain('hunter2');
    expect(logs.join()).toContain('hunter2');
  });

  it('a slow call does not hold up the next one', async () => {
    const { request, finish } = setup();
    const slow = request('tools/call', { name: 'slow' }, 'a');
    expect(await request('ping', undefined, 'b')).toMatchObject({ id: 'b' });
    finish();
    expect(await slow).toMatchObject({ id: 'a', result: text('done') });
  });

  it('a cancelled call gets no response; cancelling anything else does nothing', async () => {
    const { server, request, finish, calls } = setup();
    const cancel = (requestId: unknown) => server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
    const slow = request('tools/call', { name: 'slow' }, 7);
    await cancel('7');
    await cancel({});
    expect(calls[0]?.signal.aborted).toBe(false);
    await cancel(7);
    expect(calls[0]?.signal.aborted).toBe(true);
    finish();
    expect(await slow).toBeNull();
    expect(await request('ping', undefined, 7)).toMatchObject({ id: 7, result: {} });
  });
});

describe('messages that are no request', () => {
  it.each([
    ['a request without a version', { id: 1, method: 'ping' }, { id: 1, error: { code: -32600 } }],
    ['a request with bad params', { jsonrpc: '2.0', id: 'x', method: 'ping', params: [1] }, { id: 'x', error: { code: -32600 } }],
    ['an unusable id', { jsonrpc: '2.0', id: {}, method: 'ping' }, null],
    ['a response', { jsonrpc: '2.0', id: 1, result: {} }, null],
    ['a batch', [{ jsonrpc: '2.0', id: 1, method: 'ping' }], null],
    ['null', null, null],
    ['an unknown notification', { jsonrpc: '2.0', method: 'notifications/other' }, null],
  ])('%s', async (_name, message, expected) => {
    const response = await setup().server.handle(message);
    if (expected === null) expect(response).toBeNull();
    else expect(response).toMatchObject(expected);
  });
});
