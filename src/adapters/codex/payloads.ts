/**
 * What Codex's hooks send: the arguments of `codex_hook`, one schema per event.
 * `hooks.json` names each field (`${turn_id}`), so there is nothing beyond these.
 * Recorded calls of a real Codex: fixtures/<version>/.
 */
import { AbsolutePath, PromptId, SessionId } from '../../core/schemas';
import { z } from '../../core/z';

const Base = z.object({
  /** The thread's folder. */
  cwd: AbsolutePath,
  /** The ROOT thread's id, in a subagent too; whose call it is, `_meta.threadId` says. */
  session_id: SessionId,
});
/** Codex's `turn_id`, one per turn. An unreadable one is dropped, never a failed parse. */
const InTurn = Base.extend({ turn_id: PromptId.optional().catch(undefined) });

export const SessionStartPayload = Base.extend({
  event: z.literal('SessionStart'),
  /** startup | resume | clear | compact | fork; kept open so a new value doesn't fail the parse. */
  source: z.string().optional().catch(undefined),
});
export type SessionStartPayload = z.output<typeof SessionStartPayload>;

export const UserPromptSubmitPayload = InTurn.extend({ event: z.literal('UserPromptSubmit') });
export type UserPromptSubmitPayload = z.output<typeof UserPromptSubmitPayload>;

export const PreToolUsePayload = InTurn.extend({
  event: z.literal('PreToolUse'),
  tool_name: z.string(),
  /** For `apply_patch`: the whole patch as text. */
  tool_input: z.object({ command: z.string().optional() }).optional().catch(undefined),
});
export type PreToolUsePayload = z.output<typeof PreToolUsePayload>;

export const PostToolUsePayload = InTurn.extend({ event: z.literal('PostToolUse'), tool_name: z.string() });
export type PostToolUsePayload = z.output<typeof PostToolUsePayload>;

export const StopPayload = InTurn.extend({
  event: z.literal('Stop'),
  /** The turn already goes on because a Stop hook held it. */
  stop_hook_active: z.boolean().optional().catch(undefined),
});
export type StopPayload = z.output<typeof StopPayload>;

export const CodexPayload = z.discriminatedUnion('event', [
  SessionStartPayload,
  UserPromptSubmitPayload,
  PreToolUsePayload,
  PostToolUsePayload,
  StopPayload,
]);
export type CodexPayload = z.output<typeof CodexPayload>;
