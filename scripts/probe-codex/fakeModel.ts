/** A Responses API on localhost that answers from a script, so the probe needs no account and no quota. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ModelRequest {
  /** Requests so far on this thread, from 0. */
  turn: number;
  thread: string;
  /** Text of the newest user message. */
  last: string;
  /** The newest input item is a tool's result: the model's own call was just answered. */
  afterTool: boolean;
  tools: string[];
  body: { input?: InputItem[]; tools?: ToolItem[]; client_metadata?: Record<string, string>; prompt_cache_key?: string };
  at: number;
}
interface InputItem {
  type?: string;
  role?: string;
  content?: { text?: string }[];
  output?: unknown;
  tools?: ToolItem[];
}
interface ToolItem {
  name?: string;
  type?: string;
  tools?: ToolItem[];
}

export type Reply = { say: string; afterMs?: number } | { call: string; args: object; namespace?: string } | { patch: string; afterMs?: number } | { fail: number };
export type Script = (request: ModelRequest) => Reply;

const names = (tools: ToolItem[] = [], prefix = ''): string[] =>
  tools.flatMap((t) => (t.tools ? names(t.tools, `${prefix}${t.name ?? ''}.`) : [`${prefix}${t.name ?? t.type ?? '?'}`]));

function item(reply: Exclude<Reply, { fail: number }>, id: string): object {
  if ('say' in reply) return { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text: reply.say }] };
  if ('patch' in reply) return { type: 'custom_tool_call', call_id: id, name: 'apply_patch', input: reply.patch };
  return { type: 'function_call', call_id: id, name: reply.call, arguments: JSON.stringify(reply.args), ...(reply.namespace ? { namespace: reply.namespace } : {}) };
}

export interface FakeModel {
  port: number;
  requests: ModelRequest[];
  close(): void;
}

export async function startFakeModel(script: Script): Promise<FakeModel> {
  const requests: ModelRequest[] = [];
  const perThread = new Map<string, number>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/responses')) return void res.writeHead(404).end();
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModelRequest['body'];
      const thread = body.client_metadata?.thread_id ?? body.prompt_cache_key ?? '?';
      const turn = perThread.get(thread) ?? 0;
      perThread.set(thread, turn + 1);
      const input = body.input ?? [];
      const users = input.filter((x) => x.role === 'user').map((x) => (x.content ?? []).map((c) => c.text ?? '').join(' '));
      const extra = input.filter((x) => x.type === 'additional_tools').flatMap((x) => x.tools ?? []);
      const request: ModelRequest = {
        turn, thread, last: users.at(-1) ?? '', afterTool: /_call_output$/.test(input.at(-1)?.type ?? ''),
        tools: names([...(body.tools ?? []), ...extra]), body, at: Date.now(),
      };
      requests.push(request);
      const id = `x${requests.length}`;
      const reply = script(request);
      if ('fail' in reply) return void res.writeHead(reply.fail, { 'content-type': 'application/json' }).end('{"error":{"message":"probe failure"}}');
      const usage = { input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0 };
      const events = [
        { type: 'response.created', response: { id } },
        { type: 'response.output_item.done', item: item(reply, id) },
        { type: 'response.completed', response: { id, usage } },
      ];
      const answer = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/event-stream' }).end(answer), 'afterMs' in reply ? (reply.afterMs ?? 0) : 0);
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { port: (server.address() as AddressInfo).port, requests, close: () => void server.close() };
}
