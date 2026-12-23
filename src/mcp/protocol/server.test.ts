import { describe, expect, it } from 'vitest';

import { createLogger } from '../../core/log';
import type { CallToolResult, ClientInfo } from './messages';
import { createMcpServer, type McpTool } from './server';

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] });
const tool = (name: string, call: McpTool['call']): [string, McpTool] => [
  name,
  { listing: () => ({ name, title: name, description: 'd', inputSchema: { type: 'object' } }), call },
];

function setup(onInitialized: (c: ClientInfo | null) => void = () => {}) {
  const logs: string[] = [];
  let finish = () => {};
  const server = createMcpServer({
    name: 'hub',
    version: '1',
    instructions: 'be nice',
    log: createLogger('test', { level: 'debug', sink: (l) => logs.push(l) }),
    tools: new Map([
      tool('echo', async (args) => text(JSON.stringify(args))),
      tool('slow', () => new Promise((resolve) => (finish = () => resolve(text('done'))))),
      tool('broken', () => Promise.reject(new Error('secret: hunter2'))),
    ]),
    onInitialized,
  });
  const request = (method: string, params?: unknown, id: string | number = 1) => server.handle({ jsonrpc: '2.0', id, method, params });
  return { server, request, logs, finish: () => finish() };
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

  it('refuses server/discover, so a client of revision 2026-07-28 falls back to initialize', async () => {
    expect(await setup().request('server/discover', { _meta: {} })).toMatchObject({ error: { code: -32601 } });
  });
});

describe('tools', () => {
  it('passes the raw arguments on; none at all is an empty object', async () => {
    const { request } = setup();
    expect(await request('tools/call', { name: 'echo', arguments: { a: 1 }, _meta: { progressToken: 1 } })).toMatchObject({ result: text('{"a":1}') });
    expect(await request('tools/call', { name: 'echo' })).toMatchObject({ result: text('{}') });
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
    const { server, request, finish } = setup();
    const cancel = (requestId: unknown) => server.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
    const slow = request('tools/call', { name: 'slow' }, 7);
    await cancel('7');
    await cancel({});
    await cancel(7);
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
