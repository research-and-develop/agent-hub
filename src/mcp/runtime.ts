/**
 * The session's life outside tool calls: heartbeat on a timer while the
 * process lives (an idle agent stays "live"), and end the session — which
 * releases its claims — when the process exits. A crash skips the ending;
 * the next sweep anywhere ends it once the heartbeat goes stale.
 *
 * The same timer runs retention (`pruneOld`): the only caller, so pruning
 * never delays a tool call or a hook. It reads one row per tick and works at
 * most once an hour per hub, whichever server gets there first.
 */
import { heartbeat } from '../core/agents/heartbeat';
import { HEARTBEAT_INTERVAL_MS, endSession } from '../core/agents/liveness';
import { pruneOld } from '../core/agents/prune';
import type { HubContext } from '../core/context';
import { retentionFromEnv } from '../core/retention';

export function startSessionRuntime(ctx: HubContext, intervalMs = HEARTBEAT_INTERVAL_MS): { stop(): void } {
  const retention = retentionFromEnv(ctx.env);
  if (retention.warning) ctx.log.warn(retention.warning);
  let pruning = false;
  const prune = () => {
    if (pruning) return;
    pruning = true;
    pruneOld(ctx, { retentionDays: retention.days })
      .then((r) => {
        if (r.ran) ctx.log.info('pruned old hub rows', { ...r });
      })
      .catch((e: unknown) => ctx.log.warn('pruning failed; next hour', { error: e instanceof Error ? e.message : String(e) }))
      .finally(() => (pruning = false));
  };

  const timer = setInterval(() => {
    try {
      const outcome = heartbeat(ctx);
      if (outcome === 'revived') ctx.log.warn('session was swept while this process lived; revived it');
    } catch (e) {
      ctx.log.warn('heartbeat failed', { error: e instanceof Error ? e.message : String(e) });
    }
    prune();
  }, intervalMs);
  timer.unref();

  return {
    stop() {
      clearInterval(timer);
      const id = ctx.session.id;
      if (!id) return;
      try {
        endSession(ctx.db(), id, ctx.now());
      } catch (e) {
        ctx.log.warn('could not end session on exit', { error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}
