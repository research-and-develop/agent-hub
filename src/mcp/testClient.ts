/**
 * A small MCP client for tests: it talks to a server the way a harness does
 * (handshake first), and everything it sends or gets goes through JSON, so a
 * value that would not survive the wire fails here too.
 */
import type { HubContext } from '../core/context';
import type { CallToolResult, RpcResponse, ToolListing } from './protocol/messages';
import { createHubServer, type HubServerOptions } from './server';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

export interface TestClient {
  readonly instructions: string;
  /** Any request: the raw response, or null when the server stays silent. */
  request(method: string, params?: unknown): Promise<RpcResponse | null>;
  listTools(): Promise<ToolListing[]>;
  callTool(name: string, args?: Record<string, unknown>, meta?: Record<string, unknown>): Promise<CallToolResult>;
}

export async function connectTestClient(ctx: HubContext, clientInfo = { name: 'test', version: '0' }, options: HubServerOptions = {}): Promise<TestClient> {
  const server = createHubServer(ctx, options);
  let lastId = 0;

  const request = async (method: string, params?: unknown) => {
    const response = await server.handle(wire({ jsonrpc: '2.0', id: ++lastId, method, params }));
    return response && (wire(response) as RpcResponse);
  };
  const result = async <T>(method: string, params?: unknown): Promise<T> => {
    const response = await request(method, params);
    if (!response || 'error' in response) throw new Error(`${method} failed: ${JSON.stringify(response)}`);
    return response.result as T;
  };

  const hello = await result<{ instructions: string }>('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo });
  await server.handle(wire({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  return {
    instructions: hello.instructions,
    request,
    listTools: async () => (await result<{ tools: ToolListing[] }>('tools/list')).tools,
    callTool: (name, args, meta) => result<CallToolResult>('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) }),
  };
}
