/**
 * Claude Code hook payloads (stdin JSON), one schema per event we handle.
 * Only the fields the hub uses are declared; the schema drops the rest, so the many
 * extra fields Claude Code sends (model, effort, a Write's whole
 * file content, ...) neither fail a parse nor cost memory. Recorded real
 * payloads: fixtures/<version>/.
 */
import { z } from '../../core/z';

import { AbsolutePath, PromptId, SessionTitle } from '../../core/schemas';

const Base = z.object({
  /** The session's working directory: where to look for the hub. Never process.cwd(). */
  cwd: AbsolutePath,
  /** Set when a subagent made the call. */
  agent_id: z.string().optional(),
  /** The turn's id, shared by every hook of one turn (fixtures 2.1.352). An unreadable one is dropped, never a failed parse. */
  prompt_id: PromptId.optional().catch(undefined),
});

/**
 * The session's name in Claude Code: only when it has one of its own (`--name`,
 * `/rename`, a hook's `sessionTitle`), never a generated title. Only these two
 * events carry it.
 */
const Titled = Base.extend({ session_title: SessionTitle.optional().catch(undefined) });

export const SessionStartPayload = Titled.extend({
  hook_event_name: z.literal('SessionStart'),
  /** startup | resume | clear | compact | fork; kept open so a new value doesn't fail the parse. */
  source: z.string().optional(),
});
export type SessionStartPayload = z.output<typeof SessionStartPayload>;

export const UserPromptSubmitPayload = Titled.extend({ hook_event_name: z.literal('UserPromptSubmit') });
export type UserPromptSubmitPayload = z.output<typeof UserPromptSubmitPayload>;

export const PostToolUsePayload = Base.extend({ hook_event_name: z.literal('PostToolUse'), tool_name: z.string() });
export type PostToolUsePayload = z.output<typeof PostToolUsePayload>;

export const PreToolUsePayload = Base.extend({
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string(),
  /** Edit/Write/MultiEdit send `file_path`; NotebookEdit sends `notebook_path`. */
  tool_input: z.object({ file_path: z.string().optional(), notebook_path: z.string().optional() }).optional(),
});
export type PreToolUsePayload = z.output<typeof PreToolUsePayload>;

export const StopPayload = Base.extend({ hook_event_name: z.literal('Stop'), stop_hook_active: z.boolean().optional() });
export type StopPayload = z.output<typeof StopPayload>;

/** Any payload we handle, told apart by `hook_event_name`. */
export const ClaudePayload = z.discriminatedUnion('hook_event_name', [
  SessionStartPayload,
  UserPromptSubmitPayload,
  PostToolUsePayload,
  PreToolUsePayload,
  StopPayload,
]);
export type ClaudePayload = z.output<typeof ClaudePayload>;

/**
 * The `<event>` argument of `hook.js claude <event>` → the `hook_event_name` it must carry.
 * `doorbell` and `start-doorbell` are the async hooks (H4b): a Stop and a SessionStart payload, but
 * their own handler, never `stop` or `session-start`.
 */
export const CLAUDE_EVENTS = {
  'session-start': 'SessionStart',
  'user-prompt-submit': 'UserPromptSubmit',
  'post-tool-use': 'PostToolUse',
  'pre-tool-use': 'PreToolUse',
  stop: 'Stop',
  doorbell: 'Stop',
  'start-doorbell': 'SessionStart',
} as const satisfies Record<string, ClaudePayload['hook_event_name']>;
export type ClaudeEvent = keyof typeof CLAUDE_EVENTS;

export const isClaudeEvent = (s: string): s is ClaudeEvent => Object.hasOwn(CLAUDE_EVENTS, s);
