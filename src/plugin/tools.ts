/**
 * The hub's tools inside OpenCode, under their own names. A call goes to the hub process of
 * the caller's root session: a subagent acts as its parent, as in Codex, so it can't
 * give that session another name or task.
 */
import { TOOL } from '../core/toolNames';
import type { Catalogue } from './catalogue';
import { NotOpened } from './children';
import { working, type Hub } from './hub';
import type { ToolCall } from './opencode';

const NOT_FOR_SUBAGENTS = `You are a subagent, and on the hub you act as your main session, which has its own name and task. Only it may call ${TOOL.register}; the other hub tools work here.`;

/** The answer, for the model. A refusal by the hub is thrown: that is how a tool of OpenCode fails. */
async function call(hub: Hub, name: string, input: unknown, { sessionID, signal }: ToolCall): Promise<{ content: string }> {
  const caller = await working(hub, sessionID);
  if (!caller) throw new Error('agent-hub could not find out which session this is. Try again.');
  if (!caller.isRoot && name === TOOL.register) throw new Error(NOT_FOR_SUBAGENTS);
  const bridge = await hub.registry.bridge(caller.record, hub.instance).catch((e: unknown) => {
    if (e instanceof NotOpened) return e.bridge; // the hub's own error says more than "busy"
    throw e;
  });
  const { text, isError } = await bridge.tool(caller.record.id, name, input, signal);
  if (isError) throw new Error(text);
  return { content: text };
}

export async function addTools(hub: Hub, { tools }: Catalogue): Promise<void> {
  await hub.ctx.tool.transform((editor) => {
    for (const { name, description, inputSchema } of tools) {
      editor.add({ name, description, input: inputSchema, options: { codemode: false }, execute: (input, context) => call(hub, name, input, context) });
    }
  });
}
