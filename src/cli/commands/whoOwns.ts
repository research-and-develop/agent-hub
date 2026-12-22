import { whoOwns as owners } from '../../core/claims/whoOwns';
import { HubError } from '../../core/errors';
import { ClaimTargetString, parseOrThrow } from '../../core/schemas';
import type { CliCommand } from '../command';

export const whoOwns: CliCommand = {
  name: 'who-owns',
  summary: 'Who has claimed a target: hub who-owns src/a.ts | src/lib/ | src/a.ts#fn | res:db/table',
  options: { json: { type: 'boolean', default: false } },
  run({ values, positionals }, ctx, io) {
    const [raw, ...extra] = positionals;
    if (raw === undefined || extra.length > 0) throw new HubError('INVALID_INPUT', 'who-owns takes exactly one target.');
    const result = owners(ctx, parseOrThrow(ClaimTargetString, raw, 'target'), 'hub who-owns');
    if (values.json) {
      io.out(JSON.stringify(result));
      return 0;
    }
    for (const o of result.owners) io.out(`${o.agent} claims ${o.claim} — "${o.reason}" (expires ${o.expires})`);
    for (const a of result.liveAgents ?? []) io.out(`live: ${a.name} — ${a.task}`);
    io.out(result.hint);
    return 0;
  },
};
