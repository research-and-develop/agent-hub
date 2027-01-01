/**
 * Our hooks in Codex's `hooks.json`, as pure functions: the file's JSON in → JSON
 * out. No I/O here (src/cli/install/codex/ does that); the MCP entry in
 * `config.toml` is mcpEntry.ts.
 *
 * Ours = a hook of type `mcp_tool` that calls `codex_hook` on `agent-hub`.
 *
 * Codex stores the user's approval of a hook under its position (event, group,
 * handler) with a hash of its definition. So a hook that moves or changes has to
 * be approved again, and two rules follow:
 *   - HOOK_GROUPS is frozen once released. Behaviour changes in the server.
 *   - Nobody's hook moves. Ours are replaced where they are, new ones go last, and
 *     a group of ours that leaves stays as an empty one while others follow it.
 */
import { z } from '../../core/z';

import { HubError } from '../../core/errors';
import { CODEX_HOOK, HOOK_TIMEOUT_S, MCP_SERVER_NAME } from './mcpServer';
import type { CodexPayload } from './payloads';

export type JsonObject = Record<string, unknown>;
export const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One group with our one hook. `input` names the event's fields: one that an event lacks would fail the hook. */
const group = (event: CodexPayload['event'], fields: readonly string[], matcher?: string): JsonObject => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [
    {
      type: 'mcp_tool',
      server: MCP_SERVER_NAME,
      tool: CODEX_HOOK,
      timeout: HOOK_TIMEOUT_S,
      input: { event, ...Object.fromEntries(['cwd', 'session_id', ...fields].map((f) => [f, `\${${f}}`])) },
    },
  ],
});

/** The hooks an install adds, one group each. FROZEN: changing one makes every user approve it again. */
export const HOOK_GROUPS: Readonly<Record<CodexPayload['event'], JsonObject>> = {
  SessionStart: group('SessionStart', ['source']),
  UserPromptSubmit: group('UserPromptSubmit', ['turn_id']),
  PreToolUse: group('PreToolUse', ['turn_id', 'tool_name', 'tool_input'], 'apply_patch'),
  PostToolUse: group('PostToolUse', ['turn_id', 'tool_name'], '*'),
  Stop: group('Stop', ['turn_id', 'stop_hook_active']),
};
export const HOOK_COUNT = Object.keys(HOOK_GROUPS).length;

// Only what we walk is checked; everything else passes through untouched.
const Groups = z.array(z.looseObject({ matcher: z.unknown(), hooks: z.array(z.unknown()) }));
const HooksShape = z.record(Groups);
type Group = z.output<typeof Groups>[number];

/** Parse hooks.json (null: no file yet). Refuses anything we couldn't edit safely. */
export function parseHooksFile(text: string | null, file: string): JsonObject {
  if (text === null || text.trim() === '') return {};
  const refuse = (why: string) => new HubError('INVALID_INPUT', `${file} ${why}. Fix it by hand, then re-run; nothing was changed.`, { file });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw refuse(`is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!isObject(parsed)) throw refuse('must hold a JSON object');
  if (parsed.hooks !== undefined && !HooksShape.safeParse(parsed.hooks).success) {
    throw refuse('has "hooks" in another shape than Codex uses ({"<Event>": [{"matcher"?, "hooks": [...]}]})');
  }
  return parsed;
}

export const isOurHook = (h: unknown): boolean => isObject(h) && h.type === 'mcp_tool' && h.server === MCP_SERVER_NAME && h.tool === CODEX_HOOK;

const groupsOf = (doc: JsonObject): [event: string, groups: Group[]][] => {
  const hooks = HooksShape.safeParse(doc.hooks);
  return hooks.success ? Object.entries(hooks.data) : [];
};

/** How many hooks of ours the file holds. */
export const countOurs = (doc: JsonObject): number => groupsOf(doc).flatMap(([, groups]) => groups.flatMap((g) => g.hooks)).filter(isOurHook).length;

/** One event's groups with exactly `planned` of ours in them, or none (null). */
function editGroups(groups: readonly Group[], planned: JsonObject | null): unknown[] {
  let wanted = planned;
  const out: { group: unknown; left: boolean }[] = groups.map((g) => {
    const first = g.hooks.findIndex(isOurHook);
    if (first < 0) return { group: g, left: false };
    const others = g.hooks.filter((h) => !isOurHook(h));
    if (wanted !== null) {
      const place = wanted;
      if (others.length === 0) {
        wanted = null;
        return { group: place, left: false };
      }
      // Someone put our hook into a group of their own. It may stay if the group fires when ours should.
      if ((g.matcher ?? undefined) === place.matcher) {
        wanted = null;
        const ours: unknown = Array.isArray(place.hooks) ? place.hooks[0] : undefined;
        return { group: { ...g, hooks: g.hooks.flatMap((h, i) => (i === first ? [ours] : isOurHook(h) ? [] : [h])) }, left: false };
      }
    }
    return { group: { ...g, hooks: others }, left: others.length === 0 };
  });
  while (out.at(-1)?.left) out.pop();
  return [...out.map((o) => o.group), ...(wanted === null ? [] : [wanted])];
}

function edit(doc: JsonObject, planned: Readonly<Record<string, JsonObject>>): JsonObject {
  const before = new Map(groupsOf(doc));
  const hooks: JsonObject = {};
  for (const event of new Set([...before.keys(), ...Object.keys(planned)])) {
    const groups = before.get(event) ?? [];
    const next = editGroups(groups, planned[event] ?? null);
    // An event's list goes only when removing ours emptied it.
    if (next.length > 0 || groups.length === 0) hooks[event] = next;
  }
  if (Object.keys(hooks).length > 0) return { ...doc, hooks };
  if (countOurs(doc) === 0) return doc;
  const { hooks: _emptied, ...rest } = doc;
  return rest;
}

/** Our five hooks: each replaced where it is, or added last. */
export const withOurHooks = (doc: JsonObject): JsonObject => edit(doc, HOOK_GROUPS);
/** Every hook of ours taken out. */
export const withoutOurHooks = (doc: JsonObject): JsonObject => edit(doc, {});

/** Hooks of the user that an edit moves, so Codex asks for them again: only one that stood behind ours in the same group can. */
export function movedHooks(before: JsonObject, after: JsonObject): number {
  const places = (doc: JsonObject) =>
    groupsOf(doc).flatMap(([event, groups]) => groups.flatMap((g, gi) => g.hooks.flatMap((h, hi) => (isOurHook(h) ? [] : [`${event}:${gi}:${hi}`]))));
  // An edit keeps their order, so the nth before is the nth after.
  const now = places(after);
  return places(before).filter((p, i) => p !== now[i]).length;
}

export const sameHooks = (a: JsonObject, b: JsonObject): boolean => JSON.stringify(a) === JSON.stringify(b);
export const isEmptyFile = (doc: JsonObject): boolean => Object.keys(doc).length === 0;
export const hooksText = (doc: JsonObject): string => `${JSON.stringify(doc, null, 2)}\n`;
