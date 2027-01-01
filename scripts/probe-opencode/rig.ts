/**
 * One isolated OpenCode: its own config, data, state and cache folders, two git
 * repos to work in, a fake model and any plugin folders you give it, in a temp
 * folder that is removed afterwards. Never the user's OpenCode or hub database.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startFakeModel, type FakeModel, type ModelRequest, type Script } from './fakeModel.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The probe's own plugin folder. */
export const PROBE_PLUGIN = path.join(here, 'plugin');
const PASSWORD = 'probe';

export const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls until `f` gives something, or throws after `ms`. */
export async function until<T>(what: string, f: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await nap(20)) {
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

/** The real program a shell would run: on Windows npm's shim is a `.cmd`, and the `.exe` sits in the package beside it. */
export function findOpenCode(): string {
  const names = process.platform === 'win32' ? ['opencode.exe', 'opencode.cmd'] : ['opencode'];
  const found = (process.env.PATH ?? '').split(path.delimiter).flatMap((dir) => names.map((n) => path.join(dir, n))).find((p) => existsSync(p));
  if (!found) throw new Error('opencode is not on PATH');
  if (!found.endsWith('.cmd')) return found;
  const exe = path.join(path.dirname(found), 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
  if (!existsSync(exe)) throw new Error(`no opencode.exe in the package beside ${found}`);
  return exe;
}

/** An environment in which OpenCode and the hub see only `root`. */
function isolated(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const dir = (name: string) => {
    const full = path.join(root, name);
    mkdirSync(full, { recursive: true });
    return full;
  };
  const kept = Object.entries(process.env).filter(([k]) => !/^(CLAUDE|ANTHROPIC|OPENCODE|AGENT_HUB|OPENAI|XDG_)/i.test(k));
  return {
    ...Object.fromEntries(kept),
    XDG_CONFIG_HOME: dir('config'), XDG_DATA_HOME: dir('data'), XDG_STATE_HOME: dir('state'), XDG_CACHE_HOME: dir('cache'), OPENCODE_TEST_HOME: dir('home'),
    OPENCODE_DISABLE_AUTOUPDATE: '1', AGENT_HUB_DB: path.join(root, 'hub.db'), ...extra,
  };
}

/** Asked in a throwaway home too: even `--version` may write to one. */
export function versionOf(exe: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-opencode-'));
  try {
    const printed = execFileSync(exe, ['--version'], { encoding: 'utf8', env: isolated(root), windowsHide: true, timeout: 20_000 });
    return /\d+\.\d+\.\d+\S*/.exec(printed)?.[0] ?? `unknown (${printed.trim()})`;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

/** A line the probe plugin logged. */
export interface LogEntry extends Record<string, unknown> {
  t: number;
  pid: number;
  ev: string;
  /** Which instance of the plugin, and its folder. */
  me?: number;
  dir?: string;
  /** The session. */
  s?: string;
  tool?: string;
  type?: string;
  first?: boolean;
}
/** An event OpenCode sent to all its clients. */
export interface ServerEvent {
  t: number;
  type: string;
  location?: { directory: string };
  data: Record<string, unknown> & { sessionID?: string };
}
export interface SessionInfo {
  id: string;
  parentID?: string;
  fork?: { sessionID: string };
  title?: string;
  location: { directory: string };
}

export interface RigOptions {
  script: Script;
  /** What the probe plugin does (`plugin/server.js`); null: don't install it. */
  plugin?: Record<string, unknown> | null;
  /** The model's name. OpenCode picks the edit tools by it: `gpt-…` gets `patch`. */
  model?: string;
  /** More for opencode.json. */
  config?: Record<string, unknown>;
  env?: Record<string, string>;
  /** false: don't start `opencode serve`; a window then starts OpenCode's own background server. */
  serve?: boolean;
}

export const edited = (request: ModelRequest) => request.tools.filter((t) => ['write', 'edit', 'patch'].includes(t)).sort().join('+');

export class Rig {
  /** Every rig not closed yet, also one that is still starting. */
  static readonly live = new Set<Rig>();
  readonly root = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-opencode-'));
  /** Two repos, so two folders for OpenCode. */
  readonly work = path.join(this.root, 'work');
  readonly work2 = path.join(this.root, 'work2');
  /** OpenCode's config folder; plugin folders go to `plugins/` in it. */
  readonly config = path.join(this.root, 'config', 'opencode');
  readonly events: ServerEvent[] = [];
  readonly env: NodeJS.ProcessEnv;
  readonly model: FakeModel;
  readonly exe: string;
  /** What a question started beside the server; ended first when the rig closes. */
  readonly cleanups: (() => Promise<void>)[] = [];
  private readonly logFile = path.join(this.root, 'probe.log');
  private server: { child: ChildProcess; url: string; feed: AbortController } | null = null;

  private constructor(exe: string, model: FakeModel, options: RigOptions) {
    Rig.live.add(this);
    this.exe = exe;
    this.model = model;
    this.env = isolated(this.root, { PROBE_LOG: this.logFile, ...options.env });
    writeFileSync(this.logFile, '');
    for (const dir of [this.work, this.work2]) execFileSync('git', ['init', '-q', dir], { windowsHide: true });
    mkdirSync(path.join(this.config, 'plugins'), { recursive: true });
    const name = options.model ?? 'fake-1';
    const limits = { capabilities: { tools: true, input: ['text'], output: ['text'] }, limit: { context: 100_000, output: 4_000 } };
    const provider = { name: 'Fake', package: '@opencode/ai/providers/openai-compatible', settings: { baseURL: `http://127.0.0.1:${model.port}/v1`, apiKey: 'none' }, models: { [name]: { name: 'Fake', ...limits } } };
    writeFileSync(path.join(this.config, 'opencode.json'), JSON.stringify({ model: `fake/${name}`, providers: { fake: provider }, ...options.config }, null, 2));
    if (options.plugin !== null) this.install('hub-probe', PROBE_PLUGIN, options.plugin ?? {});
  }

  /** Cleans up after itself when OpenCode doesn't start. */
  static async open(exe: string, options: RigOptions): Promise<Rig> {
    const rig = new Rig(exe, await startFakeModel(options.script), options);
    try {
      if (options.serve !== false) await rig.start();
      return rig;
    } catch (e) {
      await rig.close();
      throw e;
    }
  }

  /** Puts a plugin folder in place (any: the probe's, or the hub's built one), with a `config.json` if given. Returns where. */
  install(name: string, folder: string, config?: object): string {
    const to = path.join(this.config, 'plugins', name);
    // OpenCode may look at the folder any moment: it has to appear complete.
    const draft = path.join(this.root, `draft-${name}`);
    cpSync(folder, draft, { recursive: true });
    if (config) writeFileSync(path.join(draft, 'config.json'), JSON.stringify(config));
    rmSync(to, { recursive: true, force: true });
    renameSync(draft, to);
    return to;
  }

  /** The process id of the server this rig started. */
  get pid(): number | undefined {
    return this.server?.child.pid;
  }

  async start(): Promise<void> {
    const env = { ...this.env, OPENCODE_PASSWORD: PASSWORD, OPENCODE_SERVER_PASSWORD: PASSWORD };
    const child = spawn(this.exe, ['serve', '--port', '0', '--hostname', '127.0.0.1'], { env, cwd: this.work, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const server = { child, url: '', feed: new AbortController() };
    this.server = server;
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (c: Buffer) => (out += c.toString()));
    try {
      server.url = await until('the OpenCode server', () => /http:\/\/127\.0\.0\.1:\d+/.exec(out)?.[0], 25_000);
    } catch (e) {
      throw new Error(`${(e as Error).message}; it said: ${out.slice(-500)}`);
    }
    const connected = this.events.length;
    void this.follow(server.url, server.feed.signal).catch(() => undefined); // ends with the server
    await until('the event stream', () => this.events.length > connected);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.feed.abort();
    const { child } = server;
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((r) => child.once('exit', r));
    child.kill();
    await Promise.race([gone, nap(5_000)]);
  }

  private headers(): Record<string, string> {
    return { 'content-type': 'application/json', authorization: `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}` };
  }

  private async follow(url: string, signal: AbortSignal): Promise<void> {
    const response = await fetch(`${url}/api/event`, { headers: this.headers(), signal });
    let rest = '';
    for await (const piece of (response.body ?? new ReadableStream<Uint8Array>()).pipeThrough(new TextDecoderStream())) {
      const lines = (rest + piece).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.startsWith('data:')) this.events.push({ data: {}, ...(JSON.parse(line.slice(5)) as object), t: Date.now() } as unknown as ServerEvent);
    }
  }

  /** One HTTP request to the server. Throws with the status and the body when it fails. */
  async api<T = unknown>(method: string, route: string, body?: object, signal?: AbortSignal): Promise<T> {
    if (!this.server) throw new Error('the OpenCode server is not running');
    const response = await fetch(this.server.url + route, { method, headers: this.headers(), ...(body ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route.split('?')[0]}: ${response.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  /** A plugin's RPC method in a folder, called as its window part does it. */
  async rpc<T = unknown>(plugin: string, method: string, input: object, { dir = this.work, signal }: { dir?: string; signal?: AbortSignal } = {}): Promise<T> {
    return (await this.api<{ output: T }>('POST', `/api/rpc/${plugin}/${method}?location%5Bdirectory%5D=${encodeURIComponent(dir)}`, { input }, signal)).output;
  }

  async session(dir = this.work): Promise<string> {
    return (await this.api<{ data: SessionInfo }>('POST', '/api/session', { location: { directory: dir } })).data.id;
  }
  async info(id: string): Promise<SessionInfo> {
    return (await this.api<{ data: SessionInfo }>('GET', `/api/session/${id}`)).data;
  }
  prompt(id: string, text: string): Promise<unknown> {
    return this.api('POST', `/api/session/${id}/prompt`, { text });
  }
  synthetic(id: string, text: string): Promise<unknown> {
    return this.api('POST', `/api/session/${id}/synthetic`, { text, description: 'agent-hub: 1 question from agent-b' });
  }

  /** How each execution of the session ended so far: `succeeded`, `failed` or `interrupted`. */
  ends(id: string): string[] {
    return this.events.flatMap((e) => (e.data.sessionID === id ? (/^session\.execution\.(succeeded|failed|interrupted)$/.exec(e.type)?.[1] ?? []) : []));
  }
  /** Prompts and waits for the end of that execution. */
  async turn(id: string, text: string, ms?: number): Promise<string> {
    const before = this.ends(id).length;
    await this.prompt(id, text);
    return until(`the turn "${text.slice(0, 40)}" to end`, () => this.ends(id)[before], ms);
  }

  /** Requests of a real turn, not those for titles and summaries. */
  turns(): ModelRequest[] {
    return this.model.requests.filter((r) => r.tools.length > 0);
  }
  log(ev?: string): LogEntry[] {
    const entries = readFileSync(this.logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogEntry);
    return ev === undefined ? entries : entries.filter((e) => e.ev === ev);
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.cleanups.map((end) => end()));
    await this.stop();
    this.model.close();
    rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    Rig.live.delete(this);
  }
}
