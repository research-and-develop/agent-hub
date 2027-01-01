/** The window part of the probe's plugin: it tells the server part which sessions this window has open. */
import { appendFileSync } from 'node:fs';

const log = (ev, entry = {}) => appendFileSync(process.env.PROBE_LOG, `${JSON.stringify({ t: Date.now(), pid: process.pid, ev, ...entry })}\n`);
const rpc = {
  id: 'hub-probe',
  methods: {
    watch: {
      input: { type: 'object', properties: { ms: { type: 'number' }, window: { type: 'number' }, sessions: { type: 'array', items: { type: 'string' } } }, required: ['ms'], additionalProperties: false },
      output: { type: 'object', properties: { held: { type: 'number' } }, additionalProperties: false },
    },
  },
  events: {},
};

export default {
  id: 'hub-probe',
  setup(ctx) {
    log('window', { tabs: ctx.ui.tabs.enabled() });
    let last = '';
    let calls = null;
    const look = () => {
      const route = ctx.ui.router.current();
      const sessions = [...new Set([...(route.type === 'session' ? [route.sessionID] : []), ...ctx.ui.tabs.list().map((t) => t.sessionID)])];
      if (JSON.stringify(sessions) === last) return;
      last = JSON.stringify(sessions);
      log('open', { route: route.type, sessions });
      calls?.abort();
      calls = new AbortController();
      const { signal } = calls;
      const call = async () => {
        while (!signal.aborted) {
          const t = Date.now();
          try {
            await ctx.client.rpc(rpc).watch({ ms: 60_000, window: process.pid, sessions }, { signal, location: ctx.location ?? ctx.data.location.default() });
          } catch (e) {
            if (!signal.aborted) log('window-refused', { after: Date.now() - t, error: String(e?.message ?? e).slice(0, 200) });
          }
          if (!signal.aborted) await new Promise((r) => setTimeout(r, 250));
        }
      };
      void call();
    };
    const timer = setInterval(look, 200);
    look();
    return () => {
      clearInterval(timer);
      calls?.abort();
      log('window-closed');
    };
  },
};
