/**
 * A minimal MCP server: tools only, no transport. `handle` takes one decoded
 * message and resolves to the response to send, or null when there is none
 * (a notification, or a request cancelled meanwhile).
 *
 * Requests run side by side: a `hub_ask` that blocks for minutes must not hold
 * up the next call, so callers must not wait for one `handle` before the next.
 */
import type { Logger } from '../../core/log';
import {
  CallToolParams,
  CancelledParams,
  IncomingMessage,
  InitializeParams,
  PROTOCOL_VERSIONS,
  RPC_ERROR,
  RequestId,
  type CallToolResult,
  type ClientInfo,
  type RpcResponse,
  type ToolCall,
  type ToolListing,
} from './messages';

export interface McpTool {
  listing(): ToolListing;
  /** Raw arguments in; never throws for a bad argument or a refused call. */
  call(args: unknown, call: ToolCall): Promise<CallToolResult>;
}

export interface McpServerOptions {
  name: string;
  version: string;
  instructions: string;
  /** The tools this client may see and call; null when it did not say who it is. */
  tools(client: ClientInfo | null): ReadonlyMap<string, McpTool>;
  log: Logger;
  /** The handshake is done; `client` is null when it did not say who it is. */
  onInitialized(client: ClientInfo | null): void;
}

export interface McpServer {
  handle(message: unknown): Promise<RpcResponse | null>;
}

/** A refusal the client is told about, in these words. */
class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const errorText = (e: unknown) => (e instanceof Error ? (e.stack ?? e.message) : String(e));

export function createMcpServer(opts: McpServerOptions): McpServer {
  const { log } = opts;
  const running = new Map<RequestId, AbortController>();
  let client: ClientInfo | null = null;

  function initialize(params: unknown): object {
    const parsed = InitializeParams.safeParse(params ?? {});
    if (!parsed.success) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Invalid initialize params: ${parsed.error.message}`);
    client = parsed.data.clientInfo ?? null;
    const wanted = parsed.data.protocolVersion;
    return {
      protocolVersion: PROTOCOL_VERSIONS.find((v) => v === wanted) ?? PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: opts.name, version: opts.version },
      instructions: opts.instructions,
    };
  }

  async function callTool(params: unknown, signal: AbortSignal): Promise<object> {
    const parsed = CallToolParams.safeParse(params);
    if (!parsed.success) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Invalid tools/call params: ${parsed.error.message}`);
    const tool = opts.tools(client).get(parsed.data.name);
    if (!tool) throw new RpcError(RPC_ERROR.INVALID_PARAMS, `Unknown tool: ${parsed.data.name}`);
    return tool.call(parsed.data.arguments ?? {}, { meta: parsed.data._meta ?? {}, signal });
  }

  async function answer(method: string, params: unknown, signal: AbortSignal): Promise<object> {
    switch (method) {
      case 'initialize':
        return initialize(params);
      case 'ping':
        return {};
      case 'tools/list':
        return { tools: [...opts.tools(client).values()].map((t) => t.listing()) };
      case 'tools/call':
        return callTool(params, signal);
      default:
        throw new RpcError(RPC_ERROR.METHOD_NOT_FOUND, 'Method not found');
    }
  }

  /** Nothing can be answered here, so a failure is only logged. */
  function notified(method: string, params: unknown): void {
    if (method === 'notifications/cancelled') {
      const parsed = CancelledParams.safeParse(params);
      if (parsed.success) running.get(parsed.data.requestId)?.abort();
      return;
    }
    if (method !== 'notifications/initialized') return;
    try {
      opts.onInitialized(client);
    } catch (e) {
      log.error('the handshake hook failed', { error: errorText(e) });
    }
  }

  async function respond(id: RequestId, method: string, params: unknown): Promise<RpcResponse | null> {
    const request = new AbortController();
    running.set(id, request);
    try {
      const result = await answer(method, params, request.signal);
      return request.signal.aborted ? null : { jsonrpc: '2.0', id, result };
    } catch (e) {
      if (request.signal.aborted) return null;
      if (e instanceof RpcError) return { jsonrpc: '2.0', id, error: { code: e.code, message: e.message } };
      log.error('request failed unexpectedly', { method, error: errorText(e) });
      return { jsonrpc: '2.0', id, error: { code: RPC_ERROR.INTERNAL, message: 'Internal error; details are in the hub log (stderr).' } };
    } finally {
      if (running.get(id) === request) running.delete(id);
    }
  }

  return {
    async handle(message) {
      const parsed = IncomingMessage.safeParse(message);
      if (!parsed.success) {
        log.warn('ignored a message that is not a JSON-RPC request', { error: parsed.error.message });
        // Answer only what was meant as a request: we send none, so a stray response gets silence.
        const id = RequestId.safeParse((message as { id?: unknown } | null)?.id);
        const isRequest = typeof message === 'object' && message !== null && 'method' in message;
        return id.success && isRequest ? { jsonrpc: '2.0', id: id.data, error: { code: RPC_ERROR.INVALID_REQUEST, message: 'Invalid request' } } : null;
      }
      const { id, method, params } = parsed.data;
      if (id !== undefined) return respond(id, method, params);
      notified(method, params);
      return null;
    },
  };
}
