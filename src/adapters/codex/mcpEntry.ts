/**
 * Our MCP server in Codex's `config.toml` (`[mcp_servers.agent-hub]`), as pure
 * functions. Codex itself writes the file (`config/batchWrite`), one key at a time,
 * so the user's comments and the entry's other keys (`env`, `startup_timeout_sec`,
 * a tool's own `approval_mode`) stay as they are.
 */
import path from 'node:path';

import type { NodeCommand } from '../../core/schemas';
import { isObject, type JsonObject } from './install';
import { CODEX_HOOK, MCP_SERVER_NAME, NO_WAKE } from './mcpServer';

export const ENTRY_KEY = `mcp_servers.${MCP_SERVER_NAME}`;

/** One change for `config/batchWrite`. A null value takes the key out. */
export interface ConfigEdit {
  keyPath: string;
  value: unknown;
}

/** Codex gives a server only a few variables of its own environment; these are the ones the hub reads. */
const ENV_VARS = ['CODEX_HOME', 'CODEX_SQLITE_HOME', 'AGENT_HUB_DB', 'AGENT_HUB_LOG_LEVEL', 'AGENT_HUB_AUTO_REGISTER', 'AGENT_HUB_RETENTION_DAYS'];
/** `hub_ask` may wait 120 s for its answer; Codex's own limit is 60. */
const TOOL_TIMEOUT_S = 150;
const APPROVAL = 'default_tools_approval_mode';
const APPROVE = 'approve';

export interface EntryChoices {
  node: NodeCommand;
  /** Absolute path of dist/mcp.js. */
  mcpJs: string;
  /** Wake the session when it is idle. */
  doorbell: boolean;
  /** Hub tools run without a prompt. */
  allow: boolean;
}

/** The keys that are ours, as they should be; null = not there. `current`: the entry now. */
export function entryKeys(current: JsonObject | null, { node, mcpJs, doorbell, allow }: EntryChoices): JsonObject {
  const named: unknown[] = Array.isArray(current?.env_vars) ? current.env_vars : [];
  return {
    command: node,
    args: [mcpJs, ...(doorbell ? [] : [NO_WAKE])],
    tool_timeout_sec: TOOL_TIMEOUT_S,
    env_vars: [...named, ...ENV_VARS.filter((v) => !named.includes(v))],
    // Without our rule, a mode the user chose stays.
    [APPROVAL]: allow ? APPROVE : current?.[APPROVAL] === APPROVE ? null : (current?.[APPROVAL] ?? null),
  };
}

/** What has to change, and nothing that is already so: a second install writes nothing. */
export function entryEdits(current: JsonObject | null, wanted: JsonObject): ConfigEdit[] {
  return Object.entries(wanted)
    .filter(([key, value]) => JSON.stringify(current?.[key] ?? null) !== JSON.stringify(value))
    .map(([key, value]) => ({ keyPath: `${ENTRY_KEY}.${key}`, value }));
}

/** The edits that take `edits` back. */
export function undoEdits(current: JsonObject | null, edits: readonly ConfigEdit[]): ConfigEdit[] {
  if (current === null) return [{ keyPath: ENTRY_KEY, value: null }];
  return edits.map(({ keyPath }) => ({ keyPath, value: current[keyPath.slice(ENTRY_KEY.length + 1)] ?? null }));
}

const serversOf = (config: JsonObject): JsonObject => (isObject(config.mcp_servers) ? config.mcp_servers : {});

/** Our entry in the user's config, whatever it holds; null without one. */
export function ourEntry(config: JsonObject): JsonObject | null {
  const entry = serversOf(config)[MCP_SERVER_NAME];
  return isObject(entry) ? entry : null;
}

const argsOf = (entry: JsonObject): string[] => (Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : []);

export interface KeptChoices {
  /** The Node an earlier install recorded, as written. */
  node: string | null;
  doorbell: boolean;
  allow: boolean;
}

/** What an earlier install chose, for an update that keeps it. */
export const keptChoices = (entry: JsonObject | null): KeptChoices => ({
  node: typeof entry?.command === 'string' && argsOf(entry).some((a) => path.basename(a) === 'mcp.js') ? entry.command : null,
  doorbell: entry === null || !argsOf(entry).includes(NO_WAKE),
  allow: entry === null || entry[APPROVAL] === APPROVE,
});

const normal = (file: string) => file.replaceAll('\\', '/').toLowerCase();

/** What in the config would stop the hub from working, as sentences. `hooks`: this install has hooks. */
export function configWarnings(config: JsonObject, mcpJs: string, hooks: boolean): string[] {
  const entry = ourEntry(config) ?? {};
  const list = (key: string): unknown[] | null => (Array.isArray(entry[key]) ? entry[key] : null);
  const at = `[${ENTRY_KEY}]`;
  const out: string[] = [];
  if (entry.enabled === false) out.push(`${at} has enabled = false, so Codex doesn't start the hub at all. Remove that line to use it.`);
  if (hooks && list('enabled_tools')?.includes(CODEX_HOOK) === false) out.push(`${at} has enabled_tools without "${CODEX_HOOK}", so no hub hook can run. Add it to the list.`);
  if (hooks && list('disabled_tools')?.includes(CODEX_HOOK)) out.push(`${at} has "${CODEX_HOOK}" in disabled_tools, so no hub hook can run. Take it out of the list.`);
  for (const [name, other] of Object.entries(serversOf(config))) {
    if (name === MCP_SERVER_NAME || !isObject(other)) continue;
    const runsOurs = [other.command, ...argsOf(other)].some((a) => typeof a === 'string' && (normal(a) === normal(mcpJs) || normal(a).endsWith('/agent-hub/dist/mcp.js')));
    if (runsOurs) out.push(`[mcp_servers.${name}] runs agent-hub too, so every session would have its tools twice. Remove it: codex mcp remove ${name}`);
  }
  const inToml = isObject(config.hooks) ? Object.values(config.hooks).some(Array.isArray) : false;
  if (hooks && inToml) out.push('there are hooks in config.toml as well as in hooks.json. Both run, but Codex warns about it at every start.');
  return out;
}

const tomlValue = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  // A literal string keeps a Windows path readable; JSON's escapes are TOML's too.
  return typeof v === 'string' && v.includes('\\') && !/['\r\n]/.test(v) ? `'${v}'` : JSON.stringify(v);
};

/** The entry as text, for someone who has to paste it. */
export const entryBlock = (wanted: JsonObject): string[] => [
  `[${ENTRY_KEY}]`,
  ...Object.entries(wanted).flatMap(([key, value]) => (value === null ? [] : [`${key} = ${tomlValue(value)}`])),
];
