/** `open`: the plugin started this process for a session. It joins (`../dispatch.ts`); the answer is what only now can be known. */
import { getAgent } from '../../../core/agents/queries';
import type { HubContext } from '../../../core/context';
import { lastPosition } from '../../../core/messages/cursors';
import type { SessionId } from '../../../core/schemas';
import type { AnswerTo } from '../wire';

/** Ask BEFORE joining: a message sent once others can see the session must lie above the floor. */
export function opening(ctx: HubContext, session: SessionId): AnswerTo<'open'> {
  const db = ctx.db();
  return { start: getAgent(db, session) ? 'resume' : 'new', floor: lastPosition(db) };
}
