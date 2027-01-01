import { existsSync } from 'node:fs';
import path from 'node:path';

import { NO_PROJECT } from '../../core/agents/list';
import { sessionsOnOtherBuild } from '../../core/agents/otherBuild';
import { walkGitDirs } from '../../core/gitDirs';
import { LEGACY_HUB_DB_FILENAME } from '../../core/location';
import { retentionFromEnv } from '../../core/retention';
import { readHubStatus } from '../../core/status';
import { HUB_VERSION } from '../../core/version';
import type { CliCommand } from '../command';
import { codexHookStatus } from '../install/codex/approvals';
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
  summary: 'Where the hub DB lives, its schema version, live agent / claim / message counts, the sessions to restart after a rebuild, and Codex hooks that wait for approval.',
  options: { json: { type: 'boolean', default: false } },
  async run({ values }, ctx, io) {
    const location = ctx.location();
    const retention = retentionFromEnv(ctx.env);
    if (retention.warning) io.err(retention.warning);
    const deps = depsFor(ctx);
    const installed = deps.installedBuild();
    const outdated = installed === null ? [] : sessionsOnOtherBuild(ctx, installed);
    const s = readHubStatus(ctx.db(), location.path, ctx.now(), retention.days);
    const leftover = leftoverHub(ctx.cwd, ctx.env);
    const missingHooks = missingHookFiles(deps, { projectDir: whereAmI(ctx).projectDir, configDir: deps.configDir });
    const codexHooks = (await codexHookStatus(deps)) ?? [];
    if (values.json) {
      io.out(JSON.stringify({ version: HUB_VERSION, source: location.source, ...s, leftover, missingHooks, codexHooks, installedBuild: installed, otherBuild: outdated }));
      return 0;
    }
    io.out(`agent-hub ${HUB_VERSION}`);
    io.out(`db:       ${s.dbPath} (${location.source === 'env' ? 'AGENT_HUB_DB' : 'machine-wide'})`);
    io.out(`schema:   v${s.schemaVersion}`);
    io.out(`agents:   ${s.liveAgents} live, in ${s.liveProjects} ${s.liveProjects === 1 ? 'project' : 'projects'}`);
    io.out(`claims:   ${s.activeClaims} active`);
    io.out(`messages: ${s.unreadMessages} unread`);
    io.out(`keeps:    ${s.retentionDays} days of ended sessions and quiet threads (AGENT_HUB_RETENTION_DAYS)`);
    if (outdated.length > 0) {
      io.out(`restart:  ${outdated.length} live ${outdated.length === 1 ? 'session runs' : 'sessions run'} another build of the hub server than this one (${installed}):`);
      for (const o of outdated) io.out(`            ${o.name} — ${o.project ?? NO_PROJECT} — ${o.build ?? 'started before builds were recorded'}`);
      io.out('          Restart them to load this build.');
    }
    for (const m of missingHooks) {
      io.out(`hooks:    ${m.missing} no longer exists, so the Claude Code hooks in ${m.settings} do nothing.`);
      io.out(`          Rebuild agent-hub, or re-run hub install claude --scope ${m.scope}.`);
    }
    codexHooks.forEach((line, i) => io.out(`${i === 0 ? 'codex:   ' : '         '} ${line}`));
    if (leftover) {
      io.out(`leftover: ${leftover} is this repo's hub from an older build; it is no longer used.`);
      io.out('          Restart sessions still on the old build, then delete it.');
    }
    return 0;
  },
});

export const status = makeStatus();
