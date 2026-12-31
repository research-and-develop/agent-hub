/**
 * One isolated Codex: its own CODEX_HOME, work folder, fake model and logging MCP
 * server, in a temp folder that is removed afterwards. Never the user's Codex home
 * or hub database.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { startFakeModel, type FakeModel, type Script } from './fakeModel.ts';
import type { Behaviour } from './probeServer.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls until `f` gives something, or throws after `ms`. */
export async function until<T>(what: string, f: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await nap(25)) {
    const got = f();
    if (got !== undefined && got !== null && got !== false) return got;
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * The native `codex` a shell would run. On Windows npm installs a `.cmd` shim; the
 * real `.exe` sits in the package beside THAT shim. Searching for any `codex.exe`
 * would also find what a failed npm update leaves behind.
 */
export function findCodex(): { exe: string; version: string } {
  const win = process.platform === 'win32';
  const found = (process.env.PATH ?? '').split(path.delimiter).flatMap((dir) => (win ? ['codex.exe', 'codex.cmd'] : ['codex']).map((n) => path.join(dir, n))).find((p) => existsSync(p));
  if (!found) throw new Error('codex is not on PATH');
  let exe = found;
  if (found.endsWith('.cmd')) {
    const scope = path.join(path.dirname(found), 'node_modules', '@openai', 'codex', 'node_modules', '@openai');
    const pkg = readdirSync(scope).find((d) => d.startsWith('codex-win32-'));
    const vendor = path.join(scope, pkg ?? '', 'vendor');
    exe = path.join(vendor, readdirSync(vendor)[0] ?? '', 'bin', 'codex.exe');
  }
  const version = /\d+\.\d+\.\d+\S*/.exec(spawnSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout)?.[0];
  if (!version) throw new Error(`can't read the version of ${exe}`);
  return { exe, version };
}

export interface LogEntry {
  t: number;
  pid: number;
  ev: 'start' | 'message' | 'answered' | 'stdin-closed';
  ppid?: number;
  vars?: Record<string, string>;
  id?: number | string;
  m?: { id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> } };
}
export interface HookCall {
  t: number;
  pid: number;
  id: number | string | undefined;
  event: string;
  args: Record<string, unknown>;
  meta: Record<string, unknown>;
}

export interface RigOptions {
  script: Script;
  behaviour?: Behaviour;
  /** Hook events to install (all five by default), and extra groups placed after ours. */
  events?: string[];
  extraHooks?: Record<string, object[]>;
  hookTimeoutS?: number;
  /** Lines for the top of config.toml, and for its [features]. */
  config?: string[];
  features?: string[];
  env?: Record<string, string>;
  /** Give Codex this MCP server and hook tool instead of the logging one, which then sees nothing. */
  server?: { name: string; script: string; tool: string; args?: string[] };
}

const input: Record<string, string[]> = {
  SessionStart: ['source'],
  UserPromptSubmit: ['turn_id'],
  PreToolUse: ['turn_id', 'tool_name', 'tool_input'],
  PostToolUse: ['turn_id', 'tool_name'],
  Stop: ['turn_id', 'stop_hook_active'],
};
/** Events the adapter leaves out; a question names them in `events`. */
const otherInput: Record<string, string[]> = { Interrupt: ['turn_id'], SessionEnd: ['reason'] };
const matcher: Record<string, string> = { PreToolUse: 'apply_patch', PostToolUse: '*' };

export class Rig {
  readonly root = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-codex-'));
  readonly home = path.join(this.root, 'home');
  readonly work = path.join(this.root, 'work');
  readonly env: NodeJS.ProcessEnv;
  readonly model: FakeModel;
  readonly exe: string;
  private readonly log = path.join(this.root, 'mcp.log');
  private readonly clients: AppServer[] = [];

  private constructor(exe: string, model: FakeModel, options: RigOptions) {
    this.exe = exe;
    this.model = model;
    this.env = { ...process.env, CODEX_HOME: this.home, AGENT_HUB_DB: path.join(this.root, 'hub.db'), ...options.env };
    mkdirSync(this.home);
    mkdirSync(this.work);
    const server: NonNullable<RigOptions['server']> = options.server ?? { name: 'probe', script: path.join(here, 'probeServer.ts'), tool: 'hook' };
    const behaviour = path.join(this.root, 'behaviour.json');
    writeFileSync(behaviour, JSON.stringify(options.behaviour ?? {}));
    writeFileSync(this.log, '');
    writeFileSync(path.join(this.home, 'config.toml'), [
      'model = "gpt-5.5"', 'model_provider = "fake"', 'check_for_update_on_startup = false', ...(options.config ?? []),
      '[model_providers.fake]', 'name = "fake"', `base_url = "http://127.0.0.1:${model.port}/v1"`, 'wire_api = "responses"', 'request_max_retries = 0', 'stream_max_retries = 0',
      '[analytics]', 'enabled = false',
      '[features]', 'enable_request_compression = false', 'daemon_updates = false', 'plugins = false', 'apps = false', ...(options.features ?? []),
      `[projects.'${this.work.toLowerCase()}']`, 'trust_level = "trusted"',
      `[mcp_servers.${server.name}]`, `command = '${process.execPath}'`, `args = ['${server.script}', '${this.log}', '${behaviour}'${(server.args ?? []).map((a) => `, '${a}'`).join('')}]`,
      'env_vars = ["CODEX_HOME", "PROBE_CLIENT", "AGENT_HUB_DB"]', 'default_tools_approval_mode = "approve"', '',
    ].join('\n'));
    const entry = (event: string) => ({
      ...(matcher[event] ? { matcher: matcher[event] } : {}),
      hooks: [{ type: 'mcp_tool', server: server.name, tool: server.tool, timeout: options.hookTimeoutS ?? 10, input: Object.fromEntries([['event', event], ...['cwd', 'session_id', ...(input[event] ?? otherInput[event] ?? [])].map((k) => [k, `\${${k}}`])]) }],
    });
    const hooks: Record<string, object[]> = Object.fromEntries((options.events ?? Object.keys(input)).map((e) => [e, [entry(e)]]));
    for (const [event, groups] of Object.entries(options.extraHooks ?? {})) hooks[event] = [...(hooks[event] ?? []), ...groups];
    writeFileSync(path.join(this.home, 'hooks.json'), JSON.stringify({ hooks }, null, 2));
  }

  static async open(exe: string, options: RigOptions): Promise<Rig> {
    return new Rig(exe, await startFakeModel(options.script), options);
  }

  entries(): LogEntry[] {
    return readFileSync(this.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogEntry);
  }

  /** Calls of the hook tool, oldest first. */
  hooks(event?: string): HookCall[] {
    return this.entries().flatMap(({ t, pid, m }) => {
      if (m?.method !== 'tools/call' || m.params?.name !== 'hook') return [];
      const args = m.params.arguments ?? {};
      const call = { t, pid, id: m.id, event: String(args.event), args, meta: m.params._meta ?? {} };
      return event === undefined || call.event === event ? [call] : [];
    });
  }

  /** `codex app-server` over stdio. */
  async client(env: Record<string, string> = {}): Promise<AppServer> {
    const child = spawn(this.exe, ['app-server'], { env: { ...this.env, ...env }, cwd: this.work, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const client = new AppServer(child);
    this.clients.push(client);
    await client.rpc('initialize', { clientInfo: { name: 'hub-probe', version: '1' }, capabilities: { experimentalApi: true } });
    client.write({ method: 'initialized' });
    return client;
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map((c) => c.stop()));
    this.model.close();
    const pids = [...new Set(this.entries().map((e) => e.pid))];
    await until('the probe servers to exit', () => !pids.some(alive), 8_000).catch(() => undefined);
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export interface Notice {
  t: number;
  method: string;
  params: Record<string, unknown> & { threadId?: string; turn?: { id: string; status: string } };
}

/** Skips the approval of hooks for one thread, in this throwaway home only. A real user approves them in Codex. */
const HOOKS_ON = { config: { bypass_hook_trust: true } };

export class AppServer {
  readonly notices: Notice[] = [];
  private next = 0;
  private readonly waiting = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  private readonly child: ChildProcess;

  constructor(child: ChildProcess) {
    this.child = child;
    if (!child.stdout) throw new Error('no stdout');
    createInterface({ input: child.stdout }).on('line', (line) => {
      const m = JSON.parse(line) as { id?: number; method?: string; params?: Notice['params']; result?: unknown; error?: { message: string } };
      if (m.method !== undefined) this.notices.push({ t: Date.now(), method: m.method, params: m.params ?? {} });
      else if (m.id !== undefined) this.waiting.get(m.id)?.(m);
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }
  write(m: object): void {
    this.child.stdin?.write(`${JSON.stringify(m)}\n`);
  }
  rpc<T = unknown>(method: string, params: object): Promise<T> {
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method}: no answer in 30 s`)), 30_000);
      this.waiting.set(id, (m) => {
        clearTimeout(timer);
        if (m.error) reject(new Error(`${method}: ${m.error.message}`));
        else resolve(m.result as T);
      });
      this.write({ id, method, params });
    });
  }
  /** `thread/start`, `thread/resume` or `thread/fork`, with hooks on; the thread's id. */
  async thread(params: object, method: 'start' | 'resume' | 'fork' = 'start'): Promise<string> {
    return (await this.rpc<{ thread: { id: string } }>(`thread/${method}`, { ...HOOKS_ON, ...params })).thread.id;
  }
  /** Starts a turn; resolves with its id at once. */
  async start(threadId: string, text: string): Promise<string> {
    return (await this.rpc<{ turn: { id: string } }>('turn/start', { threadId, input: [{ type: 'text', text }] })).turn.id;
  }
  ended(turnId: string): Promise<Notice> {
    return until(`turn ${turnId} to end`, () => this.notices.find((n) => n.method === 'turn/completed' && n.params.turn?.id === turnId));
  }
  async turn(threadId: string, text: string): Promise<Notice> {
    return this.ended(await this.start(threadId, text));
  }
  /** Ends the process, and with it every thread's MCP server. */
  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise((r) => this.child.once('exit', r));
    this.child.kill();
    await gone;
  }
}
