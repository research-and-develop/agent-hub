import { replyToMessage } from '../../core/messages/send';
import { ReplyInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const reply = defineTool({
  name: TOOL.reply,
  title: 'Reply to a message',
  description:
    'Answer a message by id. Replying to a question closes it as answered. Answer against your code as it is NOW and say so ("as of c69f3824 …"). Never agree to do something your own permissions would block — that decision goes back to your human.',
  input: ReplyInput,
  run: (input, ctx) => replyToMessage(ctx, input),
});
