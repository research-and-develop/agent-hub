import { withdrawMessage } from '../../core/messages/send';
import { MessageRefInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const withdraw = defineTool({
  name: TOOL.withdraw,
  title: 'Withdraw a question you sent',
  description:
    'Close a question you sent that no longer needs an answer ("never mind, found it"), so the recipient is not woken or bothered by it.',
  input: MessageRefInput,
  run: (input, ctx) => withdrawMessage(ctx, input),
});
