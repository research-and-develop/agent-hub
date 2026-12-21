import { afterEach, describe, expect, it } from 'vitest';

import { STALE_AFTER_MS } from '../agents/liveness';
import { heartbeat } from '../agents/heartbeat';
import { registerAgent } from '../agents/register';
import { claimTarget, releaseClaims } from '../claims/claim';
import { HubError } from '../errors';
import {
  ClaimInput,
  MessageRefInput,
  ReadMessagesInput,
  RegisterInput,
  ReleaseInput,
  ReplyInput,
  SendMessageInput,
} from '../schemas';
import { fakeGit, sharedHub, type TestContextOptions } from '../testContext';
import { readInbox, unreadNudge } from './inbox';
import { readMessages } from './read';
import { replyToMessage, sendMessage, withdrawMessage } from './send';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

function agent(name: string, opts: Omit<TestContextOptions, 'dbPath' | 'clock'> = {}) {
  const ctx = hub.agent(opts);
  registerAgent(ctx, RegisterInput.parse({ name, task: `${name} task` }));
  return ctx;
}
type Ctx = ReturnType<typeof agent>;
const send = (from: Ctx, msg: Record<string, unknown>) => sendMessage(from, SendMessageInput.parse(msg));
const errorOf = (fn: () => unknown): HubError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof HubError) return e;
  }
  throw new Error('expected a HubError');
};

describe('send', () => {
  it('delivers by name and explains how the recipient will see it', () => {
    const a = agent('a');
    agent('b');
    const sent = send(a, { to: 'B', kind: 'question', body: 'Is the split_edges lock yours?\nIt holds sales_estimate_import_items.' });
    expect(sent).toMatchObject({ to: 'b', kind: 'question', superseded: 0 });
    expect(sent.delivery).toContain('next time it checks its inbox');
  });

  it('an unknown recipient lists who is live; yourself is refused', () => {
    const a = agent('a');
    agent('b');
    const unknown = errorOf(() => send(a, { to: 'nobody', kind: 'notice', body: 'hi' }));
    expect(unknown.code).toBe('NOT_FOUND');
    expect(unknown.message).toContain('Live agents: b');
    expect(errorOf(() => send(a, { to: 'a', kind: 'notice', body: 'hi' })).code).toBe('INVALID_INPUT');
  });

  it('newer replaces older: same sender, recipient and target supersedes the unread one', () => {
    const a = agent('a');
    const b = agent('b');
    send(a, { to: 'b', kind: 'question', body: 'first try', about: 'src/a.ts' });
    expect(send(a, { to: 'b', kind: 'question', body: 'better question', about: './src/a.ts' }).superseded).toBe(1);
    const digest = readInbox(b);
    expect(digest.messages.map((m) => m.subject)).toEqual(['better question']);
    expect(digest.closedWhileAway).toBe(1);
  });
});

describe('reply / withdraw', () => {
  it('replying closes the question as answered, in the same thread', () => {
    const a = agent('a');
    const b = agent('b');
    const q = send(a, { to: 'b', kind: 'question', body: 'yours?' });
    const r = replyToMessage(b, ReplyInput.parse({ to: q.messageId, body: 'Yes, as of c69f3824 — leave it.' }));
    expect(r).toMatchObject({ to: 'a', kind: 'notice', threadId: q.threadId, closedQuestion: true });
    expect(readInbox(b).messages).toEqual([]);
    expect(readInbox(a).messages.map((m) => [m.subject, m.inReplyTo])).toEqual([['Yes, as of c69f3824 — leave it.', q.messageId]]);
    expect(readInbox(a).yourOpenQuestions).toEqual([]);
  });

  it('a non-party cannot reply to or withdraw a message — NOT_FOUND, no leak', () => {
    const a = agent('a');
    agent('b');
    const c = agent('c');
    const q = send(a, { to: 'b', kind: 'question', body: 'private' });
    expect(errorOf(() => replyToMessage(c, ReplyInput.parse({ to: q.messageId, body: 'me too' }))).code).toBe('NOT_FOUND');
    expect(errorOf(() => withdrawMessage(c, MessageRefInput.parse({ messageId: q.messageId }))).code).toBe('NOT_FOUND');
  });

  it('withdrawing closes it for the recipient', () => {
    const a = agent('a');
    const b = agent('b');
    const q = send(a, { to: 'b', kind: 'question', body: 'never mind soon' });
    expect(withdrawMessage(a, MessageRefInput.parse({ messageId: q.messageId }))).toEqual({ withdrawn: true });
    expect(withdrawMessage(a, MessageRefInput.parse({ messageId: q.messageId }))).toEqual({ withdrawn: false });
    expect(readInbox(b)).toMatchObject({ messages: [], closedWhileAway: 1 });
  });
});

describe('inbox digest — staleness labels at delivery', () => {
  it('waiting questions first; expired and sender-gone are labelled', () => {
    const a = agent('a');
    const b = agent('b');
    const gone = agent('gone');
    send(a, { to: 'b', kind: 'notice', body: 'fyi: migrated' });
    send(a, { to: 'b', kind: 'question', body: 'quick one', wait: '1m' });
    send(gone, { to: 'b', kind: 'question', body: 'from a ghost' });
    hub.clock.advance(STALE_AFTER_MS + 1); // "gone" stops heartbeating; a's 1m wait expires
    heartbeat(a);
    heartbeat(b);
    const digest = readInbox(b);
    expect(digest.messages.map((m) => [m.subject, m.state, m.waitingOnYou])).toEqual([
      ['fyi: migrated', 'live', false],
      ['quick one', 'expired', false],
      ['from a ghost', 'sender-gone', false],
    ]);
    expect(digest.summary).toBe('3 messages: 1 expired, 1 notice.');
  });

  it('a question waiting on you sorts above an earlier notice', () => {
    const a = agent('a');
    const b = agent('b');
    send(a, { to: 'b', kind: 'notice', body: 'older notice' });
    hub.clock.advance(1_000);
    send(a, { to: 'b', kind: 'question', body: 'newer question' });
    const digest = readInbox(b);
    expect(digest.messages.map((m) => m.subject)).toEqual(['newer question', 'older notice']);
    expect(digest.summary).toBe('2 messages: 1 waiting on you, 1 notice.');
  });

  it('a question about a claim that was since released is obsolete', () => {
    const a = agent('a');
    const b = agent('b');
    claimTarget(b, ClaimInput.parse({ target: 'res:db/agents', reason: 'long migration' }));
    send(a, { to: 'b', kind: 'question', body: 'is your migration still running?', about: 'res:db/agents' });
    releaseClaims(b, ReleaseInput.parse({ all: true }));
    expect(readInbox(b).messages[0]).toMatchObject({ state: 'obsolete', waitingOnYou: true });
  });

  it('commits touching the target since sending → changed-since, with the count', () => {
    const a = agent('a');
    const b = agent('b', { git: fakeGit({ commitsTouchingSince: (_sha, paths) => (paths[0] === 'src/a.ts' ? 4 : 0) }) });
    send(a, { to: 'b', kind: 'question', body: 'does src/a.ts still do X?', about: 'src/a.ts#doX' });
    expect(readInbox(b).messages[0]).toMatchObject({ state: 'changed-since', note: 'since it was sent, 4 commits touched src/a.ts' });
  });
});

describe('read_messages', () => {
  it('returns full bodies and marks them read; the nudge goes quiet', () => {
    const a = agent('a');
    const b = agent('b');
    send(a, { to: 'b', kind: 'question', body: 'line one\nline two' });
    expect(unreadNudge(b, b.session.id!)).toBe('agent-hub: 1 unread message (1 question waiting on you) — call hub_inbox.');
    const { messages } = readMessages(b, ReadMessagesInput.parse({}));
    expect(messages.map((m) => m.body)).toEqual(['line one\nline two']);
    expect(unreadNudge(b, b.session.id!)).toBeNull();
    // Read but unanswered: still waiting on you.
    expect(readInbox(b).messages[0]).toMatchObject({ unread: false, waitingOnYou: true });
  });

  it('ids you are not a party to are NOT_FOUND', () => {
    const a = agent('a');
    agent('b');
    const c = agent('c');
    const q = send(a, { to: 'b', kind: 'notice', body: 'private' });
    expect(errorOf(() => readMessages(c, ReadMessagesInput.parse({ messageIds: [q.messageId] }))).code).toBe('NOT_FOUND');
  });
});
