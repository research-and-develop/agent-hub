import { sendMessage } from '../../core/messages/send';
import { SendMessageInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const send = defineTool({
  name: TOOL.send,
  title: 'Send a message to another agent',
  description:
    `Send a question (wants an answer; may wake an idle agent) or a notice (FYI; waits for the agent's next turn) to another agent by name. Make the first line self-contained. Set "about" to the file, symbol or resource it concerns so the recipient can tell if it went stale. To wait for the answer right here, use ${TOOL.ask} instead.`,
  input: SendMessageInput,
  run: (input, ctx) => sendMessage(ctx, input),
});
