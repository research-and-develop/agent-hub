import { z } from 'zod';

import { readInbox } from '../../core/messages/inbox';
import { defineTool } from '../defineTool';

export const inbox = defineTool({
  name: 'inbox',
  title: 'Check your inbox',
  description:
    'A digest of messages for you: one line each, questions waiting on you first, each labelled with whether it went stale (expired, sender gone, its claim released, its file changed since). Also lists your own unanswered questions. Read full text with read_messages.',
  input: z.object({}),
  nudge: false,
  run: (_args, ctx) => readInbox(ctx),
});
