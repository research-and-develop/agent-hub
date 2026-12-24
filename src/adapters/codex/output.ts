/**
 * The JSON a Codex hook may answer with, as the text of its MCP tool's result.
 * Codex drops an answer with a field it doesn't know, so these hold nothing
 * else (0.179.0: `codex-rs/hooks/schema/generated/`). Context reaches the model
 * as a developer message: untrusted text is framed first (`shared/framing.ts`).
 */
export type HookOutput = Record<string, unknown>;

type ContextEvent = 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse';

/** Text added to the model's context for this event. */
export const addContext = (event: ContextEvent, text: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: event, additionalContext: text },
});

/** Stop: keep the turn going, with `reason` shown to the model. */
export const blockStop = (reason: string): HookOutput => ({ decision: 'block', reason });
