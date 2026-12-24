/**
 * What `hub install claude` writes, as pure functions: settings JSON in →
 * settings JSON out, plus where each scope's files live and the `claude mcp`
 * arguments. No I/O here (src/cli/install/ does that).
 *
 * Ours = a hook entry whose exec-form `args` (or shell-form `command`)
 * contains `hook.js claude`. Only those are touched: every other key, hook,
 * group and event is left exactly as it was, and a group, event list or the
 * `hooks` object is dropped only when removing ours emptied it.
 *
 * Exec form (F0, 2.1.352): `{type:"command", command:<node>,
 * args:[<abs hook.js>, "claude", <event>], timeout}` runs node as a direct
 * child of Claude Code, so the hook's ppid is the Claude process. `<node>` is
 * an absolute path or the bare `node` (src/cli/install/chooseNode.ts). The
 * doorbell (H4b) is a second group on Stop and on SessionStart, `async` +
 * `asyncRewake` with its own timeout; `--no-doorbell` leaves both out.
 */
import path from 'node:path';

import { z } from '../../core/z';

import { HubError } from '../../core/errors';
import type { InstallScope } from '../../core/schemas';
import { DOORBELL_TIMEOUT_S } from './events/doorbell';
import { GATED_TOOLS } from './events/editGate';
import { MCP_SERVER_NAME } from './mcpServer';
import type { ClaudeEvent, ClaudePayload } from './payloads';

/** Seconds Claude Code waits for a sync hook before giving up on it. */
export const HOOK_TIMEOUT_S = 10;
const OURS = 'hook.js claude';

export interface PlannedHook {
  event: ClaudePayload['hook_event_name'];
  cli: ClaudeEvent;
  matcher?: string;
  /** Runs in the background; `asyncRewake`: its exit 2 wakes the session. */
  async?: true;
  asyncRewake?: true;
  /** Seconds; `HOOK_TIMEOUT_S` when absent. */
  timeout?: number;
}

/** The doorbell's entries: Claude Code still enforces `timeout` on an asyncRewake hook. */
const RINGS = { async: true, asyncRewake: true, timeout: DOORBELL_TIMEOUT_S } as const;
export const DOORBELL_HOOKS: readonly PlannedHook[] = [
  { event: 'SessionStart', cli: 'start-doorbell', ...RINGS },
  { event: 'Stop', cli: 'doorbell', ...RINGS },
];

/** The hooks an install adds, one group each. */
export const PLANNED_HOOKS: readonly PlannedHook[] = [
  { event: 'SessionStart', cli: 'session-start' },
  { event: 'UserPromptSubmit', cli: 'user-prompt-submit' },
  { event: 'PreToolUse', cli: 'pre-tool-use', matcher: [...GATED_TOOLS].join('|') },
  { event: 'PostToolUse', cli: 'post-tool-use', matcher: '*' },
  { event: 'Stop', cli: 'stop' },
  ...DOORBELL_HOOKS,
];

/** The planned hooks, with or without the doorbell. */
export const plannedHooks = (opts: { doorbell: boolean }): readonly PlannedHook[] =>
  opts.doorbell ? PLANNED_HOOKS : PLANNED_HOOKS.filter((h) => !DOORBELL_HOOKS.includes(h));

export interface HookCommand {
  /** The Node executable: an absolute path, or `node` (looked up on PATH). */
  node: string;
  /** Absolute path of dist/hook.js. */
  hookJs: string;
}

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

// Only what we walk is checked; everything else passes through untouched.
const HooksShape = z.record(z.array(z.looseObject({ hooks: z.array(z.unknown()) })));

const PermissionsShape = z.looseObject({ allow: z.array(z.unknown()).optional() });

/** Parse a settings file's text (null: no file yet). Refuses anything we couldn't edit safely. */
export function parseSettings(text: string | null, file: string): JsonObject {
  if (text === null || text.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new HubError('INVALID_INPUT', `${file} is not valid JSON (${e instanceof Error ? e.message : String(e)}). Fix it by hand, then re-run; nothing was changed.`, { file });
  }
  if (!isObject(parsed)) throw new HubError('INVALID_INPUT', `${file} must hold a JSON object. Fix it by hand, then re-run; nothing was changed.`, { file });
  if (parsed.hooks !== undefined && !HooksShape.safeParse(parsed.hooks).success) {
    throw new HubError(
      'INVALID_INPUT',
      `${file}: "hooks" isn't in the shape Claude Code uses ({"<Event>": [{"matcher"?, "hooks": [...]}]}). Fix it by hand, then re-run; nothing was changed.`,
      { file },
    );
  }
  if (parsed.permissions !== undefined && !PermissionsShape.safeParse(parsed.permissions).success) {
    throw new HubError(
      'INVALID_INPUT',
      `${file}: "permissions" isn't in the shape Claude Code uses ({"allow": [...], "deny": [...]}). Fix it by hand, then re-run; nothing was changed.`,
      { file },
    );
  }
  return parsed;
}

export function isOurHook(entry: unknown): boolean {
  if (!isObject(entry)) return false;
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string').join(' ') : '';
  const command = typeof entry.command === 'string' ? entry.command : '';
  return `${command} ${args}`.replace(/\\/g, '/').replace(/["']/g, '').includes(OURS);
}

/** What our exec-form hooks run, one per hook: the Node and hook.js, as written in the file. */
function ourCommands(settings: JsonObject): { node: unknown; hookJs: unknown }[] {
  const hooks = HooksShape.safeParse(settings.hooks);
  if (!hooks.success) return [];
  return Object.values(hooks.data)
    .flat()
    .flatMap((group) => group.hooks)
    .flatMap((h) => (isObject(h) && isOurHook(h) && Array.isArray(h.args) ? [{ node: h.command, hookJs: h.args[0] as unknown }] : []));
}

/** The absolute paths our exec-form hooks run: the node executable (not a bare `node`) and hook.js, each once. */
export function recordedFiles(settings: JsonObject): string[] {
  const files = ourCommands(settings)
    .flatMap((c) => [c.node, c.hookJs])
    .filter((f): f is string => typeof f === 'string' && path.isAbsolute(f));
  return [...new Set(files)];
}

/** The Node our hooks run with, as written in the file (install gives them all the same one); null without hooks of ours. */
export function recordedNode(settings: JsonObject): string | null {
  return ourCommands(settings).map((c) => c.node).find((n): n is string => typeof n === 'string') ?? null;
}

export interface SettingsEdit {
  settings: JsonObject;
  added: number;
  removed: number;
}

/** Every hook entry of ours removed; containers emptied by that removal dropped. */
export function withoutOurHooks(settings: JsonObject): SettingsEdit {
  const out = structuredClone(settings);
  let removed = 0;
  if (!isObject(out.hooks)) return { settings: out, added: 0, removed };
  const hooks = out.hooks;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    let touched = false;
    const kept = groups.flatMap((group: unknown) => {
      if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
      const entries = group.hooks.filter((h) => !isOurHook(h));
      const gone = group.hooks.length - entries.length;
      if (gone === 0) return [group];
      removed += gone;
      touched = true;
      return entries.length === 0 ? [] : [{ ...group, hooks: entries }];
    });
    if (!touched) continue;
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  if (removed > 0 && Object.keys(hooks).length === 0) delete out.hooks;
  return { settings: out, added: 0, removed };
}

export function hookEntry(cmd: HookCommand, h: PlannedHook): JsonObject {
  return {
    type: 'command',
    command: cmd.node,
    args: [cmd.hookJs, 'claude', h.cli],
    ...(h.async ? { async: true } : {}),
    ...(h.asyncRewake ? { asyncRewake: true } : {}),
    timeout: h.timeout ?? HOOK_TIMEOUT_S,
  };
}

/** Ours removed wherever they were, then one fresh group per planned hook appended. */
export function withOurHooks(settings: JsonObject, cmd: HookCommand, planned: readonly PlannedHook[] = PLANNED_HOOKS): SettingsEdit {
  const { settings: out, removed } = withoutOurHooks(settings);
  const hooks: JsonObject = isObject(out.hooks) ? out.hooks : {};
  for (const h of planned) {
    const existing = hooks[h.event];
    const list: unknown[] = Array.isArray(existing) ? existing : [];
    list.push({ ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [hookEntry(cmd, h)] });
    hooks[h.event] = list;
  }
  out.hooks = hooks;
  return { settings: out, added: planned.length, removed };
}

export const sameSettings = (a: JsonObject, b: JsonObject): boolean => JSON.stringify(a) === JSON.stringify(b);
export const isEmptySettings = (s: JsonObject): boolean => Object.keys(s).length === 0;
export const settingsText = (s: JsonObject): string => `${JSON.stringify(s, null, 2)}\n`;

export interface ScopeDirs {
  /** Top of this worktree; null outside a repo (then only `user` can be installed). */
  projectDir: string | null;
  /** Claude Code's config dir: CLAUDE_CONFIG_DIR, else ~/.claude. */
  configDir: string;
}

/** The settings file a scope's hooks live in; null when the scope needs a repo and there is none. */
export function settingsFile(scope: InstallScope, dirs: ScopeDirs): string | null {
  if (scope === 'user') return path.join(dirs.configDir, 'settings.json');
  if (dirs.projectDir === null) return null;
  return path.join(dirs.projectDir, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');
}

export const mcpAddArgs = (scope: InstallScope, node: string, mcpJs: string): string[] => [
  'mcp', 'add', '--scope', scope, MCP_SERVER_NAME, '--', node, mcpJs,
];
export const mcpRemoveArgs = (scope: InstallScope): string[] => ['mcp', 'remove', '--scope', scope, MCP_SERVER_NAME];

/** `claude mcp remove` on a scope without the server: exit 1 with this text. Not an error for us. */
export const isMcpNotFound = (output: string): boolean => /No MCP server named/i.test(output);
