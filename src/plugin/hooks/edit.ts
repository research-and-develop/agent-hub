/** Before and after the tools that edit files. Lets everything through yet (P4). */
import type { Hub } from '../hub';
import type { ToolHooks } from '../opencode';

/** The one hook that may throw: a refusal, whose text the model gets. */
export async function beforeEdit(_hub: Hub, _event: ToolHooks['execute.before']): Promise<void> {}

export async function afterEdit(_hub: Hub, _event: ToolHooks['execute.after']): Promise<void> {}
