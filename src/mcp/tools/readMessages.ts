import { readMessages as read } from '../../core/messages/read';
import { ReadMessagesInput } from '../../core/schemas';
import { defineTool } from '../defineTool';

export const readMessages = defineTool({
  name: 'read_messages',
  title: 'Read messages in full',
  description: 'Full text of messages by id (or, with no ids, of every open unread message to you), marking them read.',
  input: ReadMessagesInput,
  nudge: false,
  run: (input, ctx) => read(ctx, input),
});
