/** A claimed wake: it starts a turn with the note. Starts none yet (P6), so the message may wake again. */
import type { OpenCodeSessionId } from '../../adapters/opencode/sessionId';
import type { Note } from '../../adapters/opencode/wire';
import type { PluginContext } from '../opencode';

export async function deliver(_ctx: PluginContext, _root: OpenCodeSessionId, _note: Note): Promise<boolean> {
  return false;
}
