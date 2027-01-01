/**
 * The plugin inside the OpenCode server: one instance per folder. It loads the hub's tools,
 * hangs the hooks in and follows the events; what a session needs is decided in
 * `registry.ts`. The hub's database is never opened here: this process serves every
 * window, and a wait for a lock would stop them all.
 */
import { PluginConfig } from '../adapters/opencode/wire';
import { AbsolutePath } from '../core/schemas';
import { createLogger, type Logger } from '../core/log';
import { createCatalogueLoader } from './catalogue';
import { listen } from './events';
import { onContext } from './hooks/context';
import { afterEdit, beforeEdit } from './hooks/edit';
import { onIdle } from './hooks/idle';
import { onPrompt } from './hooks/prompt';
import { onStep } from './hooks/step';
import { deliver } from './hooks/wake';
import { offerWatch } from './hooks/watch';
import { guarded, type Hub } from './hub';
import { readFacts, type Plugin, type PluginContext } from './opencode';
import { Registry, type Instance } from './registry';
import { addTools } from './tools';

/** stderr may be a user's terminal here: nothing is written unless they asked for it. What they must know is a notice in the window. */
const pluginLog = () => createLogger('opencode-plugin', process.env.AGENT_HUB_LOG_LEVEL ? {} : { level: 'silent' });

function instanceFor(ctx: PluginContext, config: PluginConfig, log: Logger): Instance {
  return {
    ...config,
    folder: AbsolutePath.parse(ctx.location.directory),
    version: ctx.app.version,
    facts: (sessionID) =>
      ctx.session.get({ sessionID }).then(readFacts, (e: unknown) => {
        log.debug('OpenCode does not know the session', { sessionID, error: String(e) });
        return null;
      }),
    deliver: (root, note) => deliver(ctx, root, note),
  };
}

export const createPlugin = (rawConfig: unknown, { registry = new Registry(), log = pluginLog() } = {}): Plugin => ({
  id: 'agent-hub',
  async setup(ctx) {
    // An unreadable config is thrown: OpenCode then shows why, and goes on with the plugin it had.
    const hub: Hub = { ctx, registry, log, offered: null, instance: instanceFor(ctx, PluginConfig.parse(rawConfig), log) };
    const catalogue = createCatalogueLoader(hub, (c) => addTools(hub, c));
    const on = <E>(name: string, hook: (event: E) => Promise<void> | void) => guarded(log, name, hook);

    await ctx.session.hook('prompt', on('prompt', (e) => onPrompt(hub, catalogue, e)));
    await ctx.session.hook('context', on('context', (e) => onContext(hub, e)));
    await ctx.session.hook('experimental.step', on('step', (e) => onStep(hub, e)));
    await ctx.session.hook('experimental.idle', on('idle', (e) => onIdle(hub, e)));
    await ctx.tool.hook('execute.before', (e) => beforeEdit(hub, e));
    await ctx.tool.hook('execute.after', on('after', (e) => afterEdit(hub, e)));
    await offerWatch(hub);

    const loaded = new AbortController();
    void listen(hub, loaded.signal);
    void registry.load(hub.instance);
    void catalogue.load();
    return () => {
      loaded.abort();
      registry.unload(hub.instance);
    };
  },
});
