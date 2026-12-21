import { askQuestion } from '../../core/messages/ask';
import { AskInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const ask = defineTool({
  name: TOOL.ask,
  title: 'Ask another agent and wait briefly',
  description:
    'Ask another agent a question and block up to "block" (default 30s) for the reply — e.g. "is the uncommitted change in src/x.ts yours?". If it does not answer in time you get a pending result; keep working and the answer arrives in your inbox.',
  input: AskInput,
  run: (input, ctx) => askQuestion(ctx, input),
});
