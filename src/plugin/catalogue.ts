/**
 * The hub's tools and instructions, as OpenCode is to offer them. A short-lived hub
 * process is asked once per build; it joins nothing, because no call names a session.
 * They come a moment after the plugin is loaded, so a prompt waits for them, but never long.
 */
import { Bridge, type HubTool } from './bridge';
import type { Hub } from './hub';
import type { Instance, Shared } from './registry';

export interface Catalogue {
  instructions: string;
  tools: HubTool[];
}

export const CATALOGUE_TIMING = { /** So long a prompt waits. */ promptMs: 3_000, /** A failed try is repeated no sooner. */ retryMs: 30_000 };

async function ask({ node, mcp, folder: cwd, version }: Instance): Promise<Catalogue> {
  const bridge = new Bridge({ node, mcp, cwd, version });
  try {
    return { instructions: await bridge.ready, tools: await bridge.tools() };
  } finally {
    bridge.end();
  }
}

function fromShared(shared: Shared, instance: Instance): Promise<Catalogue> {
  if (shared.catalogue?.build === instance.build) return shared.catalogue.asked;
  const mine = { build: instance.build, asked: ask(instance) };
  shared.catalogue = mine;
  mine.asked.catch(() => {
    if (shared.catalogue === mine) shared.catalogue = null;
  });
  return mine.asked;
}

export interface CatalogueLoader {
  /** Settles when the tools are added, or when that failed. Never rejects. */
  load(): Promise<void>;
  /** Before a prompt: waits a little, and tries again what failed a while ago. */
  forPrompt(): Promise<void>;
}

export function createCatalogueLoader(hub: Hub, add: (c: Catalogue) => Promise<void>, timing = CATALOGUE_TIMING): CatalogueLoader {
  const { registry: { shared }, instance, log } = hub;
  let running: Promise<void> | null = null;
  let triedAt = 0;
  const once = async () => {
    triedAt = performance.now();
    try {
      const catalogue = await fromShared(shared, instance);
      shared.problem = null;
      await add(catalogue).then(
        () => (hub.offered = catalogue),
        (e: unknown) => log.debug('the tools could not be added; the plugin was unloaded meanwhile?', { error: String(e) }),
      );
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log.warn('the hub can’t be started', { error: why });
      shared.problem = `agent-hub can't be started, so this OpenCode isn't on the hub. ${why} Run "hub install opencode" again (it is set up to run ${instance.mcp}).`;
    }
  };
  const load = () => (running ??= once().finally(() => (running = null)));
  return {
    load,
    async forPrompt() {
      if (hub.offered || (!running && performance.now() - triedAt < timing.retryMs)) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([load(), new Promise((r) => (timer = setTimeout(r, timing.promptMs)))]);
      clearTimeout(timer);
    },
  };
}
