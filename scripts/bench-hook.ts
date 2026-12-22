/**
 * Hook latency (non-gating): runs the built dist/hook.js the way Claude Code
 * does (a fresh `node` process, payload on stdin) and prints median and p95
 * of 30 runs for: bare node, the hook with no hub DB, the hook with a DB, and
 * the edit gate (PreToolUse) with a DB and nothing claimed.
 * Usage: npm run build && npm run bench:hook
 *        npm run bench:hook -- --servers 20   (the same with 20 MCP servers
 *        heartbeating on that DB, then hub_list_agents with 30 live agents)
 *
 * Runs under Node's type stripping: erasable TS only, no project imports.
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'dist', 'hook.js');
const hub = path.join(root, 'dist', 'hub.js');
const mcp = path.join(root, 'dist', 'mcp.js');
const servers = Number(parseArgs({ options: { servers: { type: 'string', default: '0' } } }).values.servers);
if (!existsSync(hook) || !existsSync(hub)) {
  process.stderr.write('dist/hook.js or dist/hub.js missing: run "npm run build" first.\n');
  process.exit(1);
}

const RUNS = 30;
const WARMUP = 3;
const LIST_AGENTS = 30;
const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-bench-'));
const fixture = path.join(root, 'src', 'adapters', 'claude', 'fixtures', '2.1.352', 'post-tool-use.bash.json');
const payload = JSON.stringify({ ...JSON.parse(readFileSync(fixture, 'utf8')), cwd: dir });
// The edit gate needs a worktree: a minimal `.git` the hook's filesystem walk accepts.
mkdirSync(path.join(dir, '.git'));
writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
const editFixture = path.join(root, 'src', 'adapters', 'claude', 'fixtures', '2.1.352', 'pre-tool-use.edit.json');
const editPayload = JSON.stringify({
  ...JSON.parse(readFileSync(editFixture, 'utf8')),
  cwd: dir,
  tool_input: { file_path: path.join(dir, 'src', 'x.ts'), old_string: 'a', new_string: 'b' },
});

function time(args: string[], env: NodeJS.ProcessEnv, input: string): number {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, args, { env, input, encoding: 'utf8' });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  if (r.stdout.trim() !== '') throw new Error(`unexpected stdout: ${r.stdout}`);
  return ms;
}

function measure(label: string, args: string[], env: NodeJS.ProcessEnv, input = ''): void {
  for (let i = 0; i < WARMUP; i++) time(args, env, input);
  report(label, Array.from({ length: RUNS }, () => time(args, env, input)));
}

function report(label: string, samples: number[]): void {
  const ms = samples.sort((a, b) => a - b);
  const at = (q: number) => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)] ?? NaN;
  process.stdout.write(`${label.padEnd(22)} median ${at(0.5).toFixed(1).padStart(6)} ms   p95 ${at(0.95).toFixed(1).padStart(6)} ms\n`);
}

interface BenchServer {
  /** Calls a tool; resolves with its text, rejects on an error result. */
  call(tool: string, args: object): Promise<string>;
  stop(): Promise<void>;
}

interface Reply {
  id?: number;
  error?: { message: string };
  result?: { isError?: boolean; content?: { text?: string }[] };
}

async function startServer(entry: string, cwd: string, env: NodeJS.ProcessEnv): Promise<BenchServer> {
  const child = spawn(process.execPath, [entry], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map<number, (r: Reply) => void>();
  let lastId = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id === undefined) return;
    waiting.get(reply.id)?.(reply);
    waiting.delete(reply.id);
  });
  const send = (msg: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  const request = (method: string, params: object) =>
    new Promise<Reply>((resolve) => {
      const id = ++lastId;
      waiting.set(id, resolve);
      send({ id, method, params });
    });

  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench', version: '1' } });
  send({ method: 'notifications/initialized' });
  return {
    async call(tool, args) {
      const r = await request('tools/call', { name: tool, arguments: args });
      const text = r.result?.content?.map((c) => c.text ?? '').join('\n') ?? '';
      if (r.error || r.result?.isError) throw new Error(`${tool}: ${r.error?.message ?? text}`);
      return text;
    },
    async stop() {
      const exited = once(child, 'exit');
      child.stdin.end();
      await exited;
    },
  };
}

const load: BenchServer[] = [];
/** Bring the load to `n` live agents. The first call of each one registers it. */
async function grow(n: number, env: NodeJS.ProcessEnv): Promise<void> {
  while (load.length < n) {
    const server = await startServer(mcp, dir, env);
    load.push(server);
    await server.call('hub_list_agents', {});
  }
}

try {
  const base = { ...process.env, CLAUDE_PID: '4242', AGENT_HUB_LOG_LEVEL: 'silent' };
  const withDb = { ...base, AGENT_HUB_DB: path.join(dir, 'hub.db') };
  const created = spawnSync(process.execPath, [hub, 'status'], { env: withDb, encoding: 'utf8' });
  if (created.status !== 0) throw new Error(`could not create the hub DB: ${created.stderr}`);

  process.stdout.write(`node ${process.version}, ${os.platform()} ${os.release()}, ${os.cpus()[0]?.model ?? 'cpu?'}\n`);
  if (servers > 0) {
    await grow(servers, withDb);
    process.stdout.write(`${servers} MCP servers heartbeating on the hub DB\n`);
  }
  measure('bare node', ['-e', ''], base);
  measure('hook, no hub DB', [hook, 'claude', 'post-tool-use'], { ...base, AGENT_HUB_DB: path.join(dir, 'missing.db') }, payload);
  measure('hook, with hub DB', [hook, 'claude', 'post-tool-use'], withDb, payload);
  measure('edit gate, with hub DB', [hook, 'claude', 'pre-tool-use'], withDb, editPayload);

  if (servers > 0) {
    await grow(LIST_AGENTS, withDb);
    const samples: number[] = [];
    for (let i = 0; i < WARMUP + RUNS; i++) {
      const t0 = process.hrtime.bigint();
      const text = await load[0]!.call('hub_list_agents', {});
      if (i >= WARMUP) samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
      const listed = text.match(/"name":/g)?.length ?? 0;
      if (listed !== load.length) throw new Error(`hub_list_agents listed ${listed} agents, not ${load.length}: ${text.slice(0, 300)}`);
    }
    report(`list, ${load.length} live agents`, samples);
  }
} finally {
  await Promise.all(load.map((s) => s.stop()));
  rmSync(dir, { recursive: true, force: true });
}
