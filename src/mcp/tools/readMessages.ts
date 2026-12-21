import { readMessages as read } from '../../core/messages/read';
import { ReadMessagesInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const readMessages = defineTool({
  name: TOOL.readMessages,
  title: 'Read messages in full',
  description: 'Full text of messages by id (or, with no ids, of every open unread message to you), marking them read.',
  input: ReadMessagesInput,
  nudge: false,
  run: (input, ctx) => read(ctx, input),
});
