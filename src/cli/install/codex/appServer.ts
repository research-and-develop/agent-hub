/**
 * A short-lived `codex app-server`: how install reads and writes `config.toml`
 * without a TOML parser of our own, and how it learns which hooks the user has
 * approved. One JSON object per line over stdio. Every call has a time limit, and
 * the process never outlives `close()`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

import { isObject, type JsonObject } from '../../../adapters/codex/install';
import type { ConfigEdit } from '../../../adapters/codex/mcpEntry';
import { HubError } from '../../../core/errors';
import { jsonText } from '../../../core/schemas';
import { HUB_VERSION } from '../../../core/version';
import { z } from '../../../core/z';

export interface UserConfig {
  /** The user's own config.toml, without what other files add to it. */
  config: JsonObject;
  /** Names this state of the file: a write can insist on it. */
  version: string;
}

export interface CodexHook {
  /** As in hooks.json, but with a small first letter: `preToolUse`. */
  eventName: string;
  server?: string | undefined;
  tool?: string | undefined;
  sourcePath: string;
  enabled: boolean;
  /** managed | trusted | untrusted | modified */
  trustStatus: string;
}

export interface HooksReport {
  hooks: CodexHook[];
  /** What Codex says about hook files it can't use, in its own words. */
  warnings: string[];
}

export interface CodexApp {
  readConfig(): Promise<UserConfig>;
  /** Writes all edits or none, and only if the file is still `version`. `note`: something else overrides what was written. */
  writeConfig(edits: readonly ConfigEdit[], version: string): Promise<{ version: string; note: string | null }>;
  listHooks(): Promise<HooksReport>;
  close(): Promise<void>;
}

const Message = jsonText(
  z.looseObject({ id: z.unknown(), method: z.string().optional(), result: z.unknown(), error: z.looseObject({ message: z.string() }).optional() }),
);
const ConfigRead = z.looseObject({
  layers: z.array(z.looseObject({ name: z.looseObject({ type: z.string(), profile: z.string().nullable().optional() }), version: z.string(), config: z.unknown() })),
});
const Written = z.looseObject({ version: z.string(), overriddenMetadata: z.looseObject({ message: z.string() }).nullable().optional() });
const HooksList = z.looseObject({
  data: z.array(
    z.looseObject({
      hooks: z.array(
        z.looseObject({
          eventName: z.string(),
          server: z.string().optional(),
          tool: z.string().optional(),
          sourcePath: z.string(),
          enabled: z.boolean(),
          trustStatus: z.string(),
        }),
      ),
      warnings: z.array(z.string()),
      errors: z.array(z.looseObject({ message: z.string() })),
    }),
  ),
});

const failed = (why: string) => new HubError('EXTERNAL_FAILED', why);
const CLOSE_MS = 2_000;

export interface AppServerOptions {
  env: NodeJS.ProcessEnv;
  /** Codex's home: no project's own config is read from there. */
  cwd: string;
  /** For each call. */
  timeoutMs: number;
  /** Tests only: what stands in for `app-server`. */
  args?: readonly string[];
}

/** Starts it and says hello. Rejects, with the process gone, when it can't be used. */
export async function openAppServer(exe: string, { env, cwd, timeoutMs, args = ['app-server'] }: AppServerOptions): Promise<CodexApp> {
  const child: ChildProcess = spawn(exe, [...args], { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let lastId = 0;
  let stderr = '';
  let over: Error | null = null;
  const end = (why: Error) => {
    over ??= why;
    for (const w of waiting.values()) w.reject(over);
    waiting.clear();
  };
  const gone = new Promise<void>((resolve) => {
    child.once('error', (e) => {
      end(failed(`codex app-server couldn't be started: ${e.message}`));
      resolve();
    });
    // 'close' comes after the last output, 'exit' may come before it.
    child.once('close', (code) => {
      end(failed(`codex app-server ended (exit ${code}): ${stderr.trim().split('\n').at(-1) || 'no output'}`));
      resolve();
    });
  });
  child.stdin?.on('error', () => undefined);
  child.stderr?.setEncoding('utf8').on('data', (text: string) => (stderr = (stderr + text).slice(-4_000)));
  if (child.stdout) {
    createInterface({ input: child.stdout }).on('line', (line) => {
      const m = Message.safeParse(line);
      // With a method it is Codex's own notice or question, and its ids are not ours.
      if (!m.success || m.data.method !== undefined || typeof m.data.id !== 'number') return;
      const w = waiting.get(m.data.id);
      waiting.delete(m.data.id);
      if (m.data.error) w?.reject(failed(m.data.error.message));
      else w?.resolve(m.data.result);
    });
  }

  const write = (message: object) => void child.stdin?.write(`${JSON.stringify(message)}\n`);
  async function call<S extends z.AnySchema>(method: string, params: object, schema: S): Promise<z.output<S>> {
    if (over !== null) throw over;
    const id = ++lastId;
    let timer: NodeJS.Timeout | undefined;
    const result = await new Promise<unknown>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      timer = setTimeout(() => {
        waiting.delete(id);
        reject(failed(`codex app-server gave no answer to ${method} in ${timeoutMs / 1000} s`));
      }, timeoutMs);
      write({ id, method, params });
    }).finally(() => clearTimeout(timer));
    const parsed = schema.safeParse(result);
    if (!parsed.success) throw failed(`codex app-server answered ${method} in a form agent-hub doesn't know`);
    return parsed.data as z.output<S>;
  }

  async function close(): Promise<void> {
    child.stdin?.end();
    const kill = setTimeout(() => child.kill(), CLOSE_MS);
    await gone;
    clearTimeout(kill);
  }

  try {
    await call('initialize', { clientInfo: { name: 'agent-hub', version: HUB_VERSION } }, z.unknown());
  } catch (e) {
    child.kill();
    await gone;
    throw e;
  }
  write({ method: 'initialized' });

  return {
    async readConfig() {
      const { layers } = await call('config/read', { includeLayers: true, excludeOrigins: true }, ConfigRead);
      const user = layers.find((l) => l.name.type === 'user' && (l.name.profile ?? null) === null);
      if (user === undefined) throw failed("codex app-server didn't name the user's config.toml");
      return { config: isObject(user.config) ? user.config : {}, version: user.version };
    },
    async writeConfig(edits, version) {
      const params = { edits: edits.map((e) => ({ ...e, mergeStrategy: 'replace' })), expectedVersion: version };
      const written = await call('config/batchWrite', params, Written);
      return { version: written.version, note: written.overriddenMetadata?.message ?? null };
    },
    async listHooks() {
      const { data } = await call('hooks/list', { cwds: [cwd] }, HooksList);
      return { hooks: data.flatMap((d) => d.hooks), warnings: data.flatMap((d) => [...d.warnings, ...d.errors.map((e) => e.message)]) };
    },
    close,
  };
}
