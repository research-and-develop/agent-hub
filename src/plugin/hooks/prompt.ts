/** Before a prompt is taken: the tools are there, and the session's hub process is on its way. */
import { OpenCodeSessionId } from '../../adapters/opencode/sessionId';
import type { CatalogueLoader } from '../catalogue';
import type { Hub } from '../hub';
import type { SessionHooks } from '../opencode';

export async function onPrompt(hub: Hub, catalogue: CatalogueLoader, { sessionID }: SessionHooks['prompt']): Promise<void> {
  await catalogue.forPrompt();
  const session = OpenCodeSessionId.safeParse(sessionID).data;
  if (!session || !hub.offered || (await hub.registry.rootOf(session, hub.instance)) !== session) return;
  // Not waited for: the first step or tool call does, if it must.
  hub.registry.bridge(hub.registry.open(session, hub.instance.folder), hub.instance).catch(() => undefined);
}
