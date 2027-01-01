/** The hub's instructions in the system prompt, where the model is offered the hub's tools. The same text each time, so the provider's cache holds. */
import type { Hub } from '../hub';
import type { SessionHooks } from '../opencode';

export function onContext({ offered }: Hub, { system, tools }: SessionHooks['context']): void {
  if (offered?.tools.some((t) => Object.hasOwn(tools, t.name))) system.push({ type: 'text', text: offered.instructions });
}
