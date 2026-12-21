import { releaseClaims } from '../../core/claims/claim';
import { ReleaseInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const release = defineTool({
  name: TOOL.release,
  title: 'Release a claim',
  description: 'Release one claim (target) or all of yours (all: true) when you finish or abandon the work.',
  input: ReleaseInput,
  run: (input, ctx) => releaseClaims(ctx, input),
});
