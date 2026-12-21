import { checkConflicts as check } from '../../core/claims/whoOwns';
import { TargetsInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const checkConflicts = defineTool({
  name: TOOL.checkConflicts,
  title: 'Check for conflicts before starting',
  description: "Run before starting work: which of these targets overlap another agent's claim, and which are clear.",
  input: TargetsInput,
  run: (input, ctx) => check(ctx, input.targets),
});
