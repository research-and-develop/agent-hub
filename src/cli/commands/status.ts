import { readHubStatus } from '../../core/status';
import { HUB_VERSION } from '../../core/version';
import type { CliCommand } from '../command';

export const status: CliCommand = {
  name: 'status',
  summary: 'Where the hub DB lives, its schema version, and live agent / claim / message counts.',
  options: { json: { type: 'boolean', default: false } },
  run({ values }, ctx, io) {
    const location = ctx.location();
    const s = readHubStatus(ctx.db(), location.path, ctx.now());
    if (values.json) {
      io.out(JSON.stringify({ version: HUB_VERSION, source: location.source, ...s }));
      return 0;
    }
    io.out(`agent-hub ${HUB_VERSION}`);
    io.out(`db:       ${s.dbPath} (${location.source === 'env' ? 'AGENT_HUB_DB' : 'git common dir'})`);
    io.out(`schema:   v${s.schemaVersion}`);
    io.out(`agents:   ${s.liveAgents} live`);
    io.out(`claims:   ${s.activeClaims} active`);
    io.out(`messages: ${s.unreadMessages} unread`);
    return 0;
  },
};
