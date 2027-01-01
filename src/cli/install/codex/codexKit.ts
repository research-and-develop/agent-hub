/**
 * Test kit for `hub install codex` (imported by tests only): a fake `codex` that
 * holds a config, applies edits as the real one does (0.180.0), and remembers what
 * the user approved by position and content, so a hook that moves loses it.
 */
import { isObject, type JsonObject } from '../../../adapters/codex/install';
import { HubError } from '../../../core/errors';
import { makeInstall, makeUninstall } from '../../commands/install';
import { CODEX_HOME, fakeDeps, run } from '../installKit';
import type { CodexHook } from './appServer';
import { hooksFile } from './approvals';
import type { CodexPort } from './port';

export const HOOKS = hooksFile(CODEX_HOME);
export const EXE = 'C:\\bin\\codex.exe';

export interface FakeCodexOptions {
  /** No `codex` on PATH. */
  missing?: boolean;
  version?: string;
  config?: JsonObject;
  /** These calls fail with this text. `write` counts calls: fail only the nth. */
  fail?: { open?: string; read?: string; write?: { at: number; why: string }; list?: string; remove?: string };
  overridden?: string;
  /** Hooks from other files that Codex lists too. */
  elsewhere?: CodexHook[];
  warnings?: string[];
}

type Group = JsonObject & { hooks: JsonObject[] };

export function fakeCodex(opts: FakeCodexOptions = {}, files: Parameters<typeof fakeDeps>[0] = {}) {
  let config: JsonObject = structuredClone(opts.config ?? {});
  let version = 1;
  let open = 0;
  const writes: { keyPath: string; value: unknown }[][] = [];
  const ran: string[][] = [];
  const approved = new Map<string, string>();
  const fails = (why: string | undefined) => {
    if (why !== undefined) throw new HubError('EXTERNAL_FAILED', why);
  };

  /** Every hook in hooks.json as Codex keys it. */
  const placed = () => {
    const doc = f.json(HOOKS) as { hooks?: Record<string, Group[]> } | undefined;
    return Object.entries(doc?.hooks ?? {}).flatMap(([event, groups]) =>
      groups.flatMap((g, gi) => g.hooks.map((hook, hi) => ({ key: `${event}:${gi}:${hi}`, event, hook, is: JSON.stringify([g.matcher, hook]) }))),
    );
  };
  const trust = (p: ReturnType<typeof placed>[number]) => {
    const was = approved.get(p.key);
    return was === undefined ? 'untrusted' : was === p.is ? 'trusted' : 'modified';
  };

  const codex: CodexPort = {
    locate: () => (opts.missing ? null : EXE),
    run: async (_exe, args) => {
      if (args[0] === '--version') return { kind: 'exited', status: opts.version === '' ? 1 : 0, output: opts.version === '' ? 'boom' : `codex-cli ${opts.version ?? '0.180.0'}` };
      ran.push([...args]);
      if (opts.fail?.remove) return { kind: 'exited', status: 1, output: opts.fail.remove };
      if (isObject(config.mcp_servers)) delete config.mcp_servers['agent-hub'];
      return { kind: 'exited', status: 0, output: 'Removed' };
    },
    async open() {
      fails(opts.fail?.open);
      open++;
      return {
        readConfig: async () => {
          fails(opts.fail?.read);
          return { config: structuredClone(config), version: `v${version}` };
        },
        writeConfig: async (edits, expected) => {
          writes.push(edits.map((e) => ({ ...e })));
          if (opts.fail?.write?.at === writes.length) fails(opts.fail.write.why);
          if (expected !== `v${version}`) fails('Configuration was modified since last read.');
          const next = structuredClone(config);
          for (const { keyPath, value } of edits) {
            const keys = keyPath.split('.');
            const last = keys.pop() ?? '';
            let at = next;
            for (const k of keys) at = (at[k] ??= {}) as JsonObject;
            if (value === null) delete at[last];
            else at[last] = value;
          }
          config = next;
          return { version: `v${++version}`, note: opts.overridden ?? null };
        },
        listHooks: async () => {
          fails(opts.fail?.list);
          const hooks = placed().map<CodexHook>((p) => ({
            eventName: p.event.charAt(0).toLowerCase() + p.event.slice(1),
            server: p.hook.server as string | undefined,
            tool: p.hook.tool as string | undefined,
            sourcePath: HOOKS,
            enabled: !off.has(p.key),
            trustStatus: trust(p),
          }));
          return { hooks: opts.warnings ? [] : [...hooks, ...(opts.elsewhere ?? [])], warnings: opts.warnings ?? [] };
        },
        close: async () => void open--,
      };
    },
  };
  const off = new Set<string>();
  const f = fakeDeps({ ...files, codex });
  return {
    ...f,
    opts,
    off,
    /** Each batch of edits Codex was given. */
    writes,
    /** `codex` commands other than `--version`. */
    ran,
    config: () => config,
    entry: () => (isObject(config.mcp_servers) ? (config.mcp_servers['agent-hub'] as JsonObject | undefined) : undefined),
    /** app-servers not closed yet. */
    stillOpen: () => open,
    /** The user approves everything that is there now. */
    approve: () => placed().forEach((p) => approved.set(p.key, p.is)),
    /** Trust of each hook that isn't ours, by its command. */
    theirs: () => Object.fromEntries(placed().filter((p) => p.hook.type === 'command').map((p) => [p.hook.command, trust(p)])),
  };
}

export type FakeCodex = ReturnType<typeof fakeCodex>;
export const installCodex = (f: FakeCodex, ...argv: string[]) => run(makeInstall(() => f.deps), ['codex', ...argv]);
export const uninstallCodex = (f: FakeCodex, ...argv: string[]) => run(makeUninstall(() => f.deps), ['codex', ...argv]);
/** A hook of the user. */
export const theirs = (command: string) => ({ hooks: [{ type: 'command', command }] });
