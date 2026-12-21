import { claimTarget } from '../../core/claims/claim';
import { ClaimInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const claim = defineTool({
  name: TOOL.claim,
  title: 'Claim what you are working on',
  description:
    "Declare that you are working on a file, directory, symbol (path#name) or shared resource (res:db/…, res:port/…), and why. Refused with the holder's name when it overlaps another agent's claim — ask them. Claims expire (default 2h); claiming again renews. Release when done.",
  input: ClaimInput,
  run: (input, ctx) => claimTarget(ctx, input),
});
