/**
 * The MCP server the probe gives Codex: it logs everything it receives, one JSON
 * line per event, and answers as the behaviour file says. Like the hub's planned
 * server it hides its hook tool from the model and refuses MCP 2026-07-28.
 * Usage (Codex starts it): node probeServer.ts <log file> <behaviour file>
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

/** Per hook event: how long to wait and which JSON to answer with (none = no output). `once` answers only the first call. */
export type Behaviour = Record<string, { delayMs?: number; output?: unknown; once?: boolean }>;

const [log = '', behaviourFile = ''] = process.argv.slice(2);
const note = (entry: object) => appendFileSync(log, `${JSON.stringify({ t: Date.now(), pid: process.pid, ...entry })}\n`);
const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const behaviour = JSON.parse(readFileSync(behaviourFile, 'utf8')) as Behaviour;
const answered = new Set<string>();
const anything = { type: 'object', properties: {}, additionalProperties: true };

const vars = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PROBE_|CODEX_)/.test(k)));
note({ ev: 'start', ppid: process.ppid, cwd: process.cwd(), vars, names: Object.keys(process.env).sort() });
process.stdin.on('end', () => note({ ev: 'stdin-closed' }));

async function call(name: string, args: Record<string, unknown>): Promise<object> {
  if (name !== 'hook') return { content: [{ type: 'text', text: 'visible-result' }] };
  const event = String(args.event);
  const b = behaviour[event];
  if (b?.delayMs) await new Promise((r) => setTimeout(r, b.delayMs));
  const quiet = b?.output === undefined || (b.once === true && answered.has(event));
  answered.add(event);
  return { content: quiet ? [] : [{ type: 'text', text: JSON.stringify(b.output) }] };
}

interface Incoming {
  id?: number | string;
  method?: string;
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line) as Incoming;
  note({ ev: 'message', m });
  if (m.id === undefined) return;
  const { id, params } = m;
  if (m.method === 'initialize') {
    const asked = params?.protocolVersion;
    send({ id, result: { protocolVersion: asked === '2026-07-28' ? '2025-11-25' : asked, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } } });
  } else if (m.method === 'tools/list') {
    const hidden = { ui: { visibility: ['app'] } };
    send({ id, result: { tools: [{ name: 'visible', description: 'Returns a fixed text.', inputSchema: anything }, { name: 'hook', description: 'Hook calls.', inputSchema: anything, _meta: hidden }] } });
  } else if (m.method === 'tools/call') {
    void call(params?.name ?? '', params?.arguments ?? {}).then((result) => {
      note({ ev: 'answered', id });
      send({ id, result });
    });
  } else send({ id, error: { code: -32601, message: 'Method not found' } });
});
