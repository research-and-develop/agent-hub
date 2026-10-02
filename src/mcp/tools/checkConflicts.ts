import { checkConflicts as check } from '../../core/claims/whoOwns';
import { TargetsInput } from '../../core/schemas';
import { defineTool } from '../defineTool';

export const checkConflicts = defineTool({
  name: 'check_conflicts',
  title: 'Check for conflicts before starting',
  description: "Run before starting work: which of these targets overlap another agent's claim, and which are clear.",
  input: TargetsInput,
  run: (input, ctx) => check(ctx, input.targets),
});
