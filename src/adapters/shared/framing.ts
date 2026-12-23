/**
 * The framing of untrusted text. Another agent's message subject is DATA, not
 * instructions: it is cleaned, cut, quoted and attributed before it reaches a
 * model, in every harness.
 */
import type { AgentName } from '../../core/schemas';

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
