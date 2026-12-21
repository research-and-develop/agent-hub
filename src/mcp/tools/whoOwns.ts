import { whoOwns as owners } from '../../core/claims/whoOwns';
import { TargetInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const whoOwns = defineTool({
  name: TOOL.whoOwns,
  title: 'Who owns this?',
  description:
    'Before blaming, reverting or "fixing" something you did not do — an uncommitted file, a failing test, a lock — ask who owns it: lists the agents whose claims overlap the target, or, if nobody claimed it, the live agents and their tasks.',
  input: TargetInput,
  run: (input, ctx) => owners(ctx, input.target),
});
