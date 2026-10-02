/**
 * The session's life outside tool calls: heartbeat on a timer while the
 * process lives (an idle agent stays "live"), and end the session — which
 * releases its claims — when the process exits. A crash skips the ending;
 * the next sweep anywhere ends it once the heartbeat goes stale.
 */
import { heartbeat } from '../core/agents/heartbeat';
import { HEARTBEAT_INTERVAL_MS, endSession } from '../core/agents/liveness';
import type { HubContext } from '../core/context';

export function startSessionRuntime(ctx: HubContext, intervalMs = HEARTBEAT_INTERVAL_MS): { stop(): void } {
  const timer = setInterval(() => {
    try {
      const outcome = heartbeat(ctx);
      if (outcome === 'revived') ctx.log.warn('session was swept while this process lived; revived it');
    } catch (e) {
      ctx.log.warn('heartbeat failed', { error: e instanceof Error ? e.message : String(e) });
    }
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
