/**
 * The part of OpenCode's plugin API (2.7.0) the plugin uses, as types of our own: this repo
 * takes no dependency on `@opencode/plugin`. What OpenCode hands over as data is read
 * with a schema, like anything that crosses a boundary.
 */
import { OpenCodeSessionId } from '../adapters/opencode/sessionId';
import { AbsolutePath } from '../core/schemas';
import { z } from '../core/z';

type Hook<E> = (event: E) => Promise<void> | void;
interface Registration {
  dispose(): Promise<void>;
}

export interface ToolCall {
  sessionID: string;
  signal: AbortSignal;
}
export interface PluginTool {
  name: string;
  description: string;
  input: object;
  /** `codemode: false`: offered to the model as it is, not through Code Mode. */
  options: { codemode: boolean };
  execute(input: unknown, call: ToolCall): Promise<{ content: string }>;
}

export interface SessionHooks {
  prompt: { sessionID: string };
  context: { sessionID: string; system: { type: 'text'; text: string }[]; tools: Record<string, unknown> };
  'experimental.step': { sessionID: string; first: boolean; messages: { text: string; description?: string }[] };
  'experimental.idle': { sessionID: string };
}
export interface ToolHooks {
  'execute.before': { sessionID: string; tool: string; id: string; input: unknown };
  'execute.after': { sessionID: string; tool: string; id: string; input: unknown } & (
    | { status: 'completed'; result: { content?: string | readonly { type: string }[] } }
    | { status: 'error' }
  );
}

export interface PluginContext {
  app: { version: string };
  location: { directory: string };
  session: {
    get(input: { sessionID: string }): Promise<unknown>;
    synthetic(input: { sessionID: string; text: string; description?: string }): Promise<unknown>;
    hook<N extends keyof SessionHooks>(name: N, callback: Hook<SessionHooks[N]>): Promise<Registration>;
  };
  tool: {
    transform(callback: (tools: { add(tool: PluginTool): void }) => void): Promise<Registration>;
    hook<N extends keyof ToolHooks>(name: N, callback: Hook<ToolHooks[N]>): Promise<Registration>;
  };
  event: { subscribe(options: { types: readonly string[]; signal: AbortSignal }): AsyncIterable<unknown> };
}

export interface Plugin {
  id: string;
  setup(ctx: PluginContext): Promise<(() => void) | void>;
}

const Location = z.object({ directory: AbsolutePath });

/** What the plugin needs to know of a session. */
export interface SessionFacts {
  parentID: OpenCodeSessionId | null;
  folder: AbsolutePath;
  executing: boolean;
  /** Its last execution failed or was interrupted. */
  failed: boolean;
  reverted: boolean;
}

const SessionInfo = z.object({
  parentID: OpenCodeSessionId.optional(),
  location: Location,
  time: z.object({ busy: z.number().optional(), idle: z.number().optional() }),
  outcome: z.string().optional(),
  revert: z.unknown(),
});

export function readFacts(info: unknown): SessionFacts | null {
  const read = SessionInfo.safeParse(info);
  if (!read.success) return null;
  const { parentID, location, time, outcome, revert } = read.data;
  return {
    parentID: parentID ?? null,
    folder: location.directory,
    executing: time.busy !== undefined && (time.idle === undefined || time.busy > time.idle),
    failed: outcome === 'failed' || outcome === 'interrupted',
    reverted: revert !== undefined && revert !== null,
  };
}

/** A session's event. `metadata.sideThread` is how a side thread differs from a fork. */
export const SessionEvent = z.object({
  type: z.string(),
  data: z.object({ sessionID: OpenCodeSessionId, parentID: OpenCodeSessionId.optional(), location: Location.optional() }),
  metadata: z.object({ sideThread: z.boolean().optional() }).optional().catch(undefined),
});
export type SessionEvent = z.output<typeof SessionEvent>;
