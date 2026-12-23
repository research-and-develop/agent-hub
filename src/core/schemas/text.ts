/**
 * Free-text datatypes. Agents write these, other agents read them — usually
 * as one line in a digest — so the rules are about staying readable:
 * no control characters, and one-liners really are one line.
 */
import { z } from '../z';

/** C0 controls except TAB / LF / CR, plus DEL. */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const LIMITS = {
  taskSummary: 200,
  claimReason: 200,
  messageBody: 8000,
  subject: 120,
} as const;

/** A trimmed single line of 1..max characters. Brand it at the use site. */
export function oneLine(max: number) {
  return z
    .string()
    .trim()
    .min(1, 'must not be empty')
    .max(max, `must be at most ${max} characters`)
    .refine((s) => !/[\r\n]/.test(s), 'must be a single line — put details in a message body instead')
    .refine((s) => !CONTROL_CHARS.test(s), 'must not contain control characters');
}

/** What an agent is working on, in one line ("splitting listForApiFeed.ts"). */
export const TaskSummary = oneLine(LIMITS.taskSummary).brand<'TaskSummary'>();
export type TaskSummary = z.output<typeof TaskSummary>;

/** Why a claim exists, in one line — shown to whoever hits the conflict. */
export const ClaimReason = oneLine(LIMITS.claimReason).brand<'ClaimReason'>();
export type ClaimReason = z.output<typeof ClaimReason>;

/**
 * A message body. Line endings are normalised to LF (agents on Windows send
 * CRLF), then trimmed. The FIRST line must stand on its own: digests show
 * only `messageSubject(body)`.
 */
export const MessageBody = z
  .string()
  .overwrite((s) => s.replace(/\r\n?/g, '\n'))
  .trim()
  .min(1, 'must not be empty')
  .max(LIMITS.messageBody, `must be at most ${LIMITS.messageBody} characters`)
  .refine((s) => !CONTROL_CHARS.test(s), 'must not contain control characters')
  .brand<'MessageBody'>();
export type MessageBody = z.output<typeof MessageBody>;

/** The digest line for a body: its first line, cut to LIMITS.subject. */
export function messageSubject(body: MessageBody): string {
  const first = body.split('\n', 1)[0] ?? '';
  return first.length <= LIMITS.subject ? first : `${first.slice(0, LIMITS.subject - 1)}…`;
}
