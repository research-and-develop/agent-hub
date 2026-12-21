import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerAgent } from '../agents/register';
import { STALE_AFTER_MS } from '../agents/liveness';
import { claimTarget } from '../claims/claim';
import type { HubContext } from '../context';
import { ClaimInput, MessageRefInput, MessageSeq, RegisterInput, SendMessageInput, type SessionId } from '../schemas';
import { sharedHub } from '../testContext';
import { hookMessages } from './hookView';
import { sendMessage, withdrawMessage } from './send';

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

function setup() {
  const isPidAlive = (p: number) => !dead.has(p);
  const sender = hub.agent({ isPidAlive });
  const me = hub.agent({ isPidAlive });
  registerAgent(sender, RegisterInput.parse({ name: 'sender', task: 't' }));
  const id = registerAgent(me, RegisterInput.parse({ name: 'me', task: 't' })).agent.session_id;
  const send = (body: string, extra: Record<string, unknown> = {}) =>
    sendMessage(sender, SendMessageInput.parse({ to: 'me', kind: 'question', body, ...extra }));
  return { sender, me, id, send, hook: hub.agent({ isPidAlive }) };
}
const view = (ctx: HubContext, id: SessionId, after = 0) => hookMessages(ctx, id, MessageSeq.parse(after));

describe('hookMessages', () => {
  it('unread open messages past the cursor, oldest first, with seq and the raw subject', () => {
    const { id, send, hook } = setup();
    send('first?\ndetails');
    send('second?');
    const all = view(hook, id);
    expect(all.map((m) => [m.subject, m.from, m.state, m.waitingOnYou])).toEqual([
      ['first?', 'sender', 'live', true],
      ['second?', 'sender', 'live', true],
    ]);
    expect(all[1]!.seq).toBeGreaterThan(all[0]!.seq);
    expect(view(hook, id, all[0]!.seq).map((m) => m.subject)).toEqual(['second?']);
  });

  it('closed messages are left out; notices never wait on you', () => {
    const { sender, id, send, hook } = setup();
    const q = send('withdrawn?');
    withdrawMessage(sender, MessageRefInput.parse({ messageId: q.messageId }));
    sendMessage(sender, SendMessageInput.parse({ to: 'me', kind: 'notice', body: 'fyi' }));
    expect(view(hook, id).map((m) => [m.subject, m.waitingOnYou])).toEqual([['fyi', false]]);
  });

  it('labels staleness read-only: a sender gone (pid dead or stale) and a released claim stop the wait; nothing is swept', () => {
    const { sender, id, send, hook } = setup();
    claimTarget(sender, ClaimInput.parse({ target: 'src/a.ts', reason: 'x' }));
    send('about a?', { about: 'src/a.ts' });
    dead.add(sender.pid);
    expect(view(hook, id)[0]).toMatchObject({ state: 'sender-gone', waitingOnYou: false });
    expect(hook.db().prepare('SELECT count(*) AS n FROM agents WHERE ended_at IS NOT NULL').get()).toEqual({ n: 0 });
    dead.clear();
    hub.clock.advance(STALE_AFTER_MS + 1);
    expect(view(hook, id)[0]!.state).toBe('sender-gone');
  });

  it('never asks git', () => {
    const { id, send } = setup();
    send('about a?', { about: 'src/a.ts' });
    const commitsTouchingSince = vi.fn(() => 3);
    const hook = hub.agent({ git: { context: () => null, commitsTouchingSince } });
    expect(view(hook, id)[0]!.state).toBe('live');
    expect(commitsTouchingSince).not.toHaveBeenCalled();
  });
});
