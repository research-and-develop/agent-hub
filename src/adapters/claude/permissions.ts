/**
 * The allow rule `hub install claude` writes, as pure functions: settings
 * JSON in → settings JSON out. `mcp__agent-hub` in `permissions.allow` lets
 * every hub tool run without a prompt (F0, 2.1.353); a `deny` anywhere still
 * wins, so a repo can take single tools away again.
 *
 * Ours = exactly that string. Every other rule stays as it was, including a
 * hand-written `mcp__agent-hub__<tool>`; `allow` and `permissions` are
 * dropped only when removing ours emptied them.
 */
import { MCP_SERVER_NAME } from './mcpServer';

export const ALLOW_RULE = `mcp__${MCP_SERVER_NAME}`;

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface AllowEdit {
  settings: JsonObject;
  allow: 'added' | 'removed' | 'unchanged';
}

/** The rule added once, after the user's own; where it already is, it stays. */
export function withAllowRule(settings: JsonObject): AllowEdit {
  const out = structuredClone(settings);
  const permissions = isObject(out.permissions) ? out.permissions : {};
  const allow: unknown[] = Array.isArray(permissions.allow) ? permissions.allow : [];
  if (allow.includes(ALLOW_RULE)) return { settings: out, allow: 'unchanged' };
  permissions.allow = [...allow, ALLOW_RULE];
  out.permissions = permissions;
  return { settings: out, allow: 'added' };
}

export function withoutAllowRule(settings: JsonObject): AllowEdit {
  const out = structuredClone(settings);
  const permissions = out.permissions;
  if (!isObject(permissions) || !Array.isArray(permissions.allow) || !permissions.allow.includes(ALLOW_RULE)) {
    return { settings: out, allow: 'unchanged' };
  }
  const kept = permissions.allow.filter((r) => r !== ALLOW_RULE);
  if (kept.length > 0) permissions.allow = kept;
  else delete permissions.allow;
  if (Object.keys(permissions).length === 0) delete out.permissions;
  return { settings: out, allow: 'removed' };
}
