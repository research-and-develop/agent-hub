/** A chat-completions API on localhost that answers from a script, so the probe needs no account and no quota. */
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ModelMessage {
  role: string;
  content?: unknown;
  tool_calls?: unknown[];
}
export interface ModelRequest {
  at: number;
  headers: IncomingHttpHeaders;
  messages: ModelMessage[];
  /** Names of the tools offered. None: OpenCode asks for something of its own (a title, a summary). */
  tools: string[];
  /** Text of the user messages, oldest first. */
  users: string[];
  /** Text of the newest message. */
  last: string;
  /** The newest message is a tool's result: the model's own call was just answered. */
  afterTool: boolean;
}

export type Reply = { say: string; afterMs?: number } | { call: string; args?: object; afterMs?: number } | { fail: number };
export type Script = (request: ModelRequest) => Reply;

export const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? '').join('\n') : '';

/** Any text anywhere in a request's messages. */
export const mentions = (request: ModelRequest, text: string): boolean => JSON.stringify(request.messages).includes(text);

export interface FakeModel {
  port: number;
  requests: ModelRequest[];
  close(): void;
}

function parse(headers: IncomingHttpHeaders, raw: string): ModelRequest {
  const body = JSON.parse(raw) as { messages?: ModelMessage[]; tools?: { function?: { name?: string } }[] };
  const messages = body.messages ?? [];
  return {
    at: Date.now(),
    headers,
    messages,
    tools: (body.tools ?? []).map((t) => t.function?.name ?? '?'),
    users: messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)),
    last: textOf(messages.at(-1)?.content),
    afterTool: messages.at(-1)?.role === 'tool',
  };
}

export async function startFakeModel(script: Script): Promise<FakeModel> {
  const requests: ModelRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) return void res.writeHead(404).end();
      const request = parse(req.headers, Buffer.concat(chunks).toString('utf8'));
      requests.push(request);
      const id = `x${requests.length}`;
      const reply = script(request);
      if ('fail' in reply) return void res.writeHead(reply.fail, { 'content-type': 'application/json' }).end('{"error":{"message":"probe failure"}}');
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const answer =
        'call' in reply
          ? chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${id}`, type: 'function', function: { name: reply.call, arguments: JSON.stringify(reply.args ?? {}) } }] }, null) + chunk({}, 'tool_calls')
          : chunk({ role: 'assistant', content: reply.say }, null) + chunk({}, 'stop');
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`${answer}data: [DONE]\n\n`), reply.afterMs ?? 0);
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
