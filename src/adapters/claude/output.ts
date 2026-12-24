/**
 * The JSON each Claude Code hook event accepts on stdout. Untrusted text
 * inside them is framed first (`shared/framing.ts`).
 * Hook contract: code.claude.com/docs/en/hooks.md (read 2026-12-17).
 */
export type HookOutput = Record<string, unknown>;

type ContextEvent = 'SessionStart' | 'UserPromptSubmit' | 'PostToolUse' | 'PreToolUse';

/** Text added to the model's context for this event. */
export const addContext = (event: ContextEvent, text: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: event, additionalContext: text },
});

/** UserPromptSubmit: text for the model, and what the session is called in Claude Code from now on (like `/rename`); null when neither. */
export const answerPrompt = (text: string | null, sessionTitle: string | null): HookOutput | null =>
  text === null && sessionTitle === null
    ? null
    : { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', ...(text === null ? {} : { additionalContext: text }), ...(sessionTitle === null ? {} : { sessionTitle }) } };

/** SessionStart: a line for the user; the model doesn't see it. Some other events drop it (docs read 2026-12-24). */
export const tellUser = (text: string): HookOutput => ({ systemMessage: text });

/** Stop: keep the turn going, with `reason` shown to the model. */
export const blockStop = (reason: string): HookOutput => ({ decision: 'block', reason });

/** PreToolUse: refuse the tool call; `reason` goes to the model. Never emits "allow" (that would skip permission prompts). */
export const denyTool = (reason: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
});
