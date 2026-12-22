import { existsSync } from 'node:fs';
import path from 'node:path';

import { walkGitDirs } from '../../core/gitDirs';
import { LEGACY_HUB_DB_FILENAME } from '../../core/location';
import { retentionFromEnv } from '../../core/retention';
import { readHubStatus } from '../../core/status';
import { HUB_VERSION } from '../../core/version';
import type { CliCommand } from '../command';
import { defaultInstallDeps } from '../install/deps';
import { missingHookFiles, whereAmI } from '../install/where';
import type { DepsFor } from './install';

/** A per-repo hub from builds before the machine-wide one, if this cwd's repo has one. */
function leftoverHub(cwd: string, env: NodeJS.ProcessEnv): string | null {
  const walk = walkGitDirs(cwd, env);
  if (walk.kind !== 'found') return null;
  const file = path.join(walk.dirs.commonDir, LEGACY_HUB_DB_FILENAME);
  return existsSync(file) ? file : null;
}

export const makeStatus = (depsFor: DepsFor = (ctx) => defaultInstallDeps(ctx.env)): CliCommand => ({
  name: 'status',
  summary: 'Where the hub DB lives, its schema version, and live agent / claim / message counts.',
  options: { json: { type: 'boolean', default: false } },
  run({ values }, ctx, io) {
    const location = ctx.location();
    const retention = retentionFromEnv(ctx.env);
    if (retention.warning) io.err(retention.warning);
    const s = readHubStatus(ctx.db(), location.path, ctx.now(), retention.days);
    const leftover = leftoverHub(ctx.cwd, ctx.env);
    const deps = depsFor(ctx);
    const missingHooks = missingHookFiles(deps, { projectDir: whereAmI(ctx).projectDir, configDir: deps.configDir });
    if (values.json) {
      io.out(JSON.stringify({ version: HUB_VERSION, source: location.source, ...s, leftover, missingHooks }));
      return 0;
    }
    io.out(`agent-hub ${HUB_VERSION}`);
    io.out(`db:       ${s.dbPath} (${location.source === 'env' ? 'AGENT_HUB_DB' : 'machine-wide'})`);
    io.out(`schema:   v${s.schemaVersion}`);
    io.out(`agents:   ${s.liveAgents} live, in ${s.liveProjects} ${s.liveProjects === 1 ? 'project' : 'projects'}`);
    io.out(`claims:   ${s.activeClaims} active`);
    io.out(`messages: ${s.unreadMessages} unread`);
    io.out(`keeps:    ${s.retentionDays} days of ended sessions and quiet threads (AGENT_HUB_RETENTION_DAYS)`);
    for (const m of missingHooks) {
      io.out(`hooks:    ${m.missing} no longer exists, so the Claude Code hooks in ${m.settings} do nothing.`);
      io.out(`          Rebuild agent-hub, or re-run hub install claude --scope ${m.scope}.`);
    }
    if (leftover) {
      io.out(`leftover: ${leftover} is this repo's hub from an older build; it is no longer used.`);
      io.out('          Restart sessions still on the old build, then delete it.');
    }
    return 0;
  },
});

export const status = makeStatus();
