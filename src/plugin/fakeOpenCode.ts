/**
 * For tests: an OpenCode without a model. Plugins are loaded per folder; a session's hooks
 * run in its folder's instance and events reach every one, as in the real one (evidence
 * O3, O14 of the plan).
 */
import type { Plugin, PluginContext, PluginTool, SessionHooks, ToolHooks } from './opencode';

export interface FakeSession {
  directory: string;
  parentID?: string;
  /** More of what `session.get` says. */
  info?: Record<string, unknown>;
}

interface Loaded {
  hooks: Map<string, (event: never) => Promise<void> | void>;
  tools: Map<string, PluginTool>;
  unload(): Promise<void>;
}

/** A queue for each subscriber. */
function stream(subscribers: Set<(event: { type: string }) => void>, types: readonly string[], signal: AbortSignal): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator]() {
      const waiting: unknown[] = [];
      let wake = () => {};
      const push = (event: { type: string }) => void (types.includes(event.type) && (waiting.push(event), wake()));
      subscribers.add(push);
      signal.addEventListener('abort', () => (subscribers.delete(push), wake()), { once: true });
      while (!signal.aborted) {
        if (waiting.length) yield waiting.shift();
        else await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

export class FakeOpenCode {
  readonly sessions = new Map<string, FakeSession>();
  /** Messages given to `session.synthetic`. */
  readonly synthetic: { sessionID: string; text: string; description?: string }[] = [];
  private readonly loaded = new Map<string, Loaded>();
  private readonly subscribers = new Set<(event: { type: string }) => void>();

  async load(directory: string, plugin: Plugin): Promise<Loaded> {
    const hooks: Loaded['hooks'] = new Map();
    const tools: Loaded['tools'] = new Map();
    const registration = { dispose: async () => {} };
    const hook = async (name: string, callback: (event: never) => Promise<void> | void) => (hooks.set(name, callback), registration);
    const ctx: PluginContext = {
      app: { version: '2.7.0' },
      location: { directory },
      session: {
        get: async ({ sessionID }) => {
          const s = this.sessions.get(sessionID);
          if (!s) throw new Error(`Session not found: ${sessionID}`);
          return { id: sessionID, location: { directory: s.directory }, time: { created: 1 }, ...(s.parentID ? { parentID: s.parentID } : {}), ...s.info };
        },
        synthetic: async (message) => void this.synthetic.push(message),
        hook,
      },
      tool: { transform: async (edit) => (edit({ add: (tool) => void tools.set(tool.name, tool) }), registration), hook },
      event: { subscribe: ({ types, signal }) => stream(this.subscribers, types, signal) },
    };
    const cleanup = await plugin.setup(ctx);
    const loaded: Loaded = {
      hooks,
      tools,
      unload: async () => {
        if (this.loaded.get(directory) === loaded) this.loaded.delete(directory);
        cleanup?.();
      },
    };
    this.loaded.set(directory, loaded);
    return loaded;
  }

  private at(sessionID: string): Loaded {
    const found = this.loaded.get(this.sessions.get(sessionID)?.directory ?? '');
    if (!found) throw new Error(`no plugin in the folder of ${sessionID}`);
    return found;
  }

  emit(type: string, sessionID: string, data: object = {}, metadata?: object): void {
    const event = { type, data: { sessionID, ...data }, ...(metadata ? { metadata } : {}) };
    for (const push of this.subscribers) push(event);
  }

  /** Runs a hook as OpenCode would, and gives the event back as the hook left it. A hook that throws throws here. */
  async run<N extends keyof SessionHooks | keyof ToolHooks>(name: N, event: (SessionHooks & ToolHooks)[N]): Promise<(SessionHooks & ToolHooks)[N]> {
    await this.at(event.sessionID).hooks.get(name)?.(event as never);
    return event;
  }

  async tool(sessionID: string, name: string, input: unknown = {}, signal = new AbortController().signal): Promise<string> {
    const tool = this.at(sessionID).tools.get(name);
    if (!tool) throw new Error(`no tool ${name}`);
    return (await tool.execute(input, { sessionID, signal })).content;
  }
}
