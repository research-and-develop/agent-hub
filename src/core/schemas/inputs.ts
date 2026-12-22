/**
 * Operation inputs — the shapes MCP tools and CLI commands accept. Field
 * names are camelCase (they are request bodies); DB columns stay snake_case.
 *
 * Defaults that depend on other fields (a question's wait) are applied by the
 * operation, not here: a schema default can't know the message kind.
 */
import { z } from 'zod';

import { AgentKind, AgentName } from './agent';
import { MessageId } from './ids';
import { ClaimTargetString } from './target';
import { ClaimReason, MessageBody, TaskSummary } from './text';
import { duration } from './time';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How long a claim lives before it must be renewed. */
export const ClaimTtl = duration({ min: MINUTE, max: 8 * HOUR });
export const DEFAULT_CLAIM_TTL_MS = 2 * HOUR;

/** How long a question's sender will wait for an answer. */
export const QuestionWait = duration({ min: 30 * SECOND, max: 2 * HOUR });
export const DEFAULT_QUESTION_WAIT_MS = 15 * MINUTE;

/** How long `ask` blocks for a reply before handing back a pending result. */
export const AskBlock = duration({ min: SECOND, max: 2 * MINUTE });
export const DEFAULT_ASK_BLOCK_MS = 30 * SECOND;

/** `hub wait`: how long the doorbell waits before giving up, and how often it looks. */
export const WaitTimeout = duration({ min: SECOND, max: 24 * HOUR });
export const DEFAULT_WAIT_TIMEOUT_MS = 8 * HOUR;
export const WaitPoll = duration({ min: 100, max: 10 * SECOND });

export const MessageKind = z.enum(['question', 'notice']);
export type MessageKind = z.output<typeof MessageKind>;

/** Why a message stopped needing attention. */
export const CloseReason = z.enum(['answered', 'withdrawn', 'superseded']);
export type CloseReason = z.output<typeof CloseReason>;

/** The label a message gets when it is finally delivered (staleness check). */
export const DeliveryState = z.enum(['live', 'changed-since', 'obsolete', 'expired', 'resolved', 'sender-gone']);
export type DeliveryState = z.output<typeof DeliveryState>;

const waitOnlyOnQuestions = (m: { kind?: MessageKind | undefined; wait?: unknown }, ctx: z.RefinementCtx) => {
  if (m.kind !== 'question' && m.wait !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['wait'], message: 'only a question waits for a reply — drop "wait" or send kind "question"' });
  }
};

export const RegisterInput = z.object({
  name: AgentName.describe('Your address for other agents — use your session name, e.g. "public-api".'),
  task: TaskSummary.describe('What you are working on, in one line.'),
  kind: AgentKind.optional().describe('Your harness. Detected from the MCP client when omitted.'),
});
export type RegisterInput = z.output<typeof RegisterInput>;

export const SendMessageInput = z
  .object({
    to: AgentName,
    kind: MessageKind.describe('"question" wants a reply and may wake an idle agent; "notice" is an FYI.'),
    body: MessageBody.describe('First line must stand alone — digests show only it.'),
    about: ClaimTargetString.optional(),
    wait: QuestionWait.optional(),
  })
  .superRefine(waitOnlyOnQuestions);
export type SendMessageInput = z.output<typeof SendMessageInput>;

export const AskInput = z.object({
  to: AgentName,
  body: MessageBody,
  about: ClaimTargetString.optional(),
  wait: QuestionWait.optional(),
  block: AskBlock.optional().describe('How long to block here for the reply (default 30s); after that the reply arrives in your inbox.'),
});
export type AskInput = z.output<typeof AskInput>;

export const ReplyInput = z
  .object({
    to: MessageId.describe('The id of the message you are answering.'),
    body: MessageBody,
    kind: MessageKind.optional().describe('Default "notice". Use "question" to ask something back.'),
    wait: QuestionWait.optional(),
  })
  .superRefine(waitOnlyOnQuestions);
export type ReplyInput = z.output<typeof ReplyInput>;

export const MessageRefInput = z.object({ messageId: MessageId });
export type MessageRefInput = z.output<typeof MessageRefInput>;

export const ReadMessagesInput = z.object({
  messageIds: z.array(MessageId).min(1).max(20).optional().describe('Omit to read every open unread message addressed to you.'),
});
export type ReadMessagesInput = z.output<typeof ReadMessagesInput>;

export const ClaimInput = z.object({
  target: ClaimTargetString,
  reason: ClaimReason,
  ttl: ClaimTtl.optional(),
  allowOverlap: z
    .boolean()
    .optional()
    .describe('Claim even though it overlaps another agent\'s claim. Only after confirming your change is independent of theirs.'),
});
export type ClaimInput = z.output<typeof ClaimInput>;

export const ReleaseInput = z
  .object({
    target: ClaimTargetString.optional(),
    all: z.boolean().optional().describe('Release every claim you hold.'),
  })
  .superRefine((r, ctx) => {
    if ((r.target === undefined) === (r.all !== true)) {
      ctx.addIssue({ code: 'custom', message: 'pass exactly one of "target" or "all: true"' });
    }
  });
export type ReleaseInput = z.output<typeof ReleaseInput>;

export const ListScope = z
  .enum(['all', 'project'])
  .meta({ description: '"all" (default): this project\'s agents in full, then every other project\'s agents one line each. "project": this project only.' });
export type ListScope = z.output<typeof ListScope>;

export const ListAgentsInput = z.object({ scope: ListScope.optional() });
export type ListAgentsInput = z.output<typeof ListAgentsInput>;

export const TargetInput = z.object({ target: ClaimTargetString });
export type TargetInput = z.output<typeof TargetInput>;

export const TargetsInput = z.object({ targets: z.array(ClaimTargetString).min(1).max(50) });
export type TargetsInput = z.output<typeof TargetsInput>;
