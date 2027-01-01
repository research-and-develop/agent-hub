/**
 * What the plugin inside OpenCode and its hub process say to each other: the arguments
 * of `opencode_hook`, one schema per event, and the answer to each. Both sides are
 * built from this file, but one may be older than the other while a hub is updated: an
 * answer that can't be read counts as none.
 *
 * All words are made in the hub process. The plugin only passes them on.
 */
import { AbsolutePath, EpochMs, MessageId, MessageSeq, NodeCommand, PromptId } from '../../core/schemas';
import { z } from '../../core/z';

/** The MCP client name the plugin gives itself. Only that client gets the hook tool; any other OpenCode is an ordinary client. */
export const PLUGIN_CLIENT = 'agent-hub-opencode';

/** The tool the plugin's hooks call (`src/mcp/opencodeHook.ts`). */
export const OPENCODE_HOOK = 'opencode_hook';

/** How long the plugin waits for an answer, except to a `wait`. */
export const HOOK_DEADLINE_MS = 5_000;
/** A call this old may not mark a message as shown, and one not sent yet isn't sent: half the deadline, so an answer that does still arrives in time. */
export const LATE_MS = HOOK_DEADLINE_MS / 2;

/** The `config.json` beside the installed plugin, written by `hub install opencode`. Changing it reloads the plugin. */
export const PluginConfig = z.object({
  /** The Node that runs the hub. */
  node: NodeCommand,
  /** `dist/mcp.js`. */
  mcp: AbsolutePath,
  /** Idle sessions are woken. */
  wake: z.boolean(),
  /** What the hub's files are; a process of another build is replaced. */
  build: z.string(),
});
export type PluginConfig = z.output<typeof PluginConfig>;

/** Why the next orientation is due: the session is new to the hub, came back to it, or lost its context. */
export const HookStart = z.enum(['new', 'resume', 'compact']);
export type HookStart = z.output<typeof HookStart>;

/** What a claimed wake wrote, for giving it back (`core/messages/doorbellWake.ts`). The plugin keeps it as it is. */
export const Receipt = z.object({ ids: z.array(MessageId), at: EpochMs, heldFrom: MessageSeq, heldTo: MessageSeq });
export type Receipt = z.output<typeof Receipt>;

const Open = z.object({ event: z.literal('open') });
/** Before a model call of the root session. */
const Step = z.object({ event: z.literal('step'), turn: PromptId, start: HookStart.optional() });
/** The turn is about to end. `held`: it goes on already because a hold kept it going. */
const Idle = z.object({ event: z.literal('idle'), turn: PromptId, held: z.boolean() });
/** Before an edit. `paths` as the tool got them, relative to `cwd`. */
const Edit = z.object({ event: z.literal('edit'), cwd: AbsolutePath, paths: z.array(z.string()) });
/** The session is idle in an open window. Without `turn` it had none since it was opened. `floor`: wake only for later messages. */
const Wait = z.object({ event: z.literal('wait'), turn: PromptId.optional(), held: z.boolean(), floor: MessageSeq.optional() });
/** The wake with this receipt started no turn. */
const Unwake = z.object({ event: z.literal('unwake'), receipt: Receipt });

export const HookCall = z.discriminatedUnion('event', [Open, Step, Idle, Edit, Wait, Unwake]);
export type HookCall = z.output<typeof HookCall>;
export type HookEvent = HookCall['event'];
export type CallOf<E extends HookEvent> = Extract<HookCall, { event: E }>;

/** `text` is for the model, `description` the one line a window shows: our words and agent names only. */
export const Note = z.object({ text: z.string(), description: z.string() });
export type Note = z.output<typeof Note>;

/** The answer to each event, when there is one. `unwake` has none. */
export const ANSWERS = {
  /** `floor`: the last message position from before the session joined. */
  open: z.object({ start: HookStart, floor: MessageSeq }),
  step: z.object({ notes: z.array(Note) }),
  /** The note that holds the turn. */
  idle: z.object({ hold: Note }),
  edit: z.discriminatedUnion('kind', [z.object({ kind: z.literal('refuse'), text: z.string() }), z.object({ kind: z.literal('note'), text: z.string() })]),
  /** `elsewhere`: another live process holds the session. */
  wait: z.discriminatedUnion('kind', [z.object({ kind: z.literal('elsewhere') }), z.object({ kind: z.literal('wake'), note: Note, receipt: Receipt })]),
} as const;
export type AnswerTo<E extends HookEvent> = E extends keyof typeof ANSWERS ? z.output<(typeof ANSWERS)[E]> : never;
export type HookAnswer = AnswerTo<HookEvent>;
