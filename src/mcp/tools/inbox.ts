import { z } from '../../core/z';

import { readInbox } from '../../core/messages/inbox';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const inbox = defineTool({
  name: TOOL.inbox,
  title: 'Check your inbox',
  description:
    `A digest of messages for you: one line each, questions waiting on you first, each labelled with whether it went stale (expired, sender gone, its claim released, its file changed since). Also lists your own unanswered questions. Read full text with ${TOOL.readMessages}.`,
  input: z.object({}),
  nudge: false,
  run: (_args, ctx) => readInbox(ctx),
});
