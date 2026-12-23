/**
 * The MCP messages this server reads and writes: JSON-RPC 2.0, revision
 * 2025-11-25 and the older ones in PROTOCOL_VERSIONS, which share the
 * `initialize` handshake. Only what a tools-only server needs.
 *
 * Revision 2026-07-28 replaced the handshake with `server/discover`. A client
 * that speaks both tries that first and, on any error it does not know, falls
 * back to `initialize`; our METHOD_NOT_FOUND is that error.
 */
import { z } from '../../core/z';

/** Newest first. A client asking for another version is offered the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'] as const;

export const RPC_ERROR = { INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 } as const;

export const RequestId = z.union([z.string(), z.int()]);
export type RequestId = z.output<typeof RequestId>;

/** A request, or a notification when it has no id. */
export const IncomingMessage = z.object({
  jsonrpc: z.literal('2.0'),
  id: RequestId.optional(),
  method: z.string(),
  params: z.looseObject({}).optional(),
});
export type IncomingMessage = z.output<typeof IncomingMessage>;

const ClientInfo = z.object({ name: z.string(), version: z.string() });
export type ClientInfo = z.output<typeof ClientInfo>;

/** Lenient: a client that leaves something out still gets a session. */
export const InitializeParams = z.object({
  protocolVersion: z.string().optional(),
  clientInfo: ClientInfo.optional().catch(undefined),
});

/** `arguments` may be left out for a tool that takes none. */
export const CallToolParams = z.object({ name: z.string(), arguments: z.unknown() });

export const CancelledParams = z.object({ requestId: RequestId });

export interface CallToolResult {
  content: { type: 'text'; text: string }[];
  isError?: true;
}

export interface ToolListing {
  name: string;
  title: string;
  description: string;
  inputSchema: z.JsonSchema;
}

export type RpcResponse =
  | { jsonrpc: '2.0'; id: RequestId; result: object }
  | { jsonrpc: '2.0'; id: RequestId; error: { code: number; message: string } };
