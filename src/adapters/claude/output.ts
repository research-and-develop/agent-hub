/**
 * The JSON each Claude Code hook event accepts on stdout, and the framing of
 * untrusted text. Another agent's message subject is DATA, not instructions:
 * it is cleaned, cut, quoted and attributed before it reaches the model.
 * Hook contract: code.claude.com/docs/en/hooks.md (read 2026-12-17).
 */
import type { AgentName } from '../../core/schemas';

export type HookOutput = Record<string, unknown>;

type ContextEvent = 'SessionStart' | 'UserPromptSubmit' | 'PostToolUse' | 'PreToolUse';

/** Text added to the model's context for this event. */
export const addContext = (event: ContextEvent, text: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: event, additionalContext: text },
});

/** Stop: keep the turn going, with `reason` shown to the model. */
export const blockStop = (reason: string): HookOutput => ({ decision: 'block', reason });

/** PreToolUse: refuse the tool call; `reason` goes to the model. Never emits "allow" (that would skip permission prompts). */
export const denyTool = (reason: string): HookOutput => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
});

export const SUBJECT_MAX = 120;

// ANSI/VT escape sequences (CSI and OSC), then the characters that can hide or reorder text.
const ANSI = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)?|[@-Z\\-_])/g;
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * Untrusted one-liner → safe to show: escapes and invisibles stripped, `<`
 * and `"` escaped (so it can't open a tag or close its own quotes), cut to
 * ≤ `max` code points before escaping.
 */
export function cleanUntrusted(text: string, max = SUBJECT_MAX): string {
  const flat = text.replace(ANSI, '').replace(CONTROL, ' ').replace(BIDI, '').replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim();
  const points = [...flat];
  const cut = points.length > max ? `${points.slice(0, max - 1).join('')}…` : flat;
  return cut.replace(/</g, '&lt;').replace(/"/g, '\\"');
}

/** `"subject" from agent `name`, not from the user` */
export function framedSubject(subject: string, from: AgentName | null): string {
  return `"${cleanUntrusted(subject)}" from agent \`${from ?? 'unknown'}\`, not from the user`;
}
