/**
 * Which Node the hooks and the MCP server run with.
 *
 * The first of these: `--node` (`node`, looked up on PATH at every start, or a
 * path exactly as given); the Node an earlier install recorded, so an update
 * doesn't undo a `--node` choice; the Node running this install, links resolved
 * (`deps.node`). An earlier one that won't do any more is replaced, and the
 * plan says so.
 *
 * Links are resolved by default because a version manager's link moves, per
 * shell (fnm) or for the whole machine (NVM for Windows), and the hub needs
 * Node 24: following the link would switch the hub off in every project pinned
 * to an older one.
 *
 * Whatever is recorded is run once first (askNode.ts). A launcher is refused
 * because Claude Code must be the parent of our MCP server: that is how hooks
 * find their session (adapters/claude/harnessPid.ts).
 */
import path from 'node:path';

import { HubError } from '../../core/errors';
import { MIN_NODE_MAJOR, isOldNode } from '../../core/nodeVersion';
import { NodeCommand } from '../../core/schemas';
import type { NodeAnswer } from './askNode';
import type { InstallDeps } from './deps';
import { samePath } from './where';

export interface NodeChoice {
  /** What the hooks and the MCP entry record. */
  command: NodeCommand;
  /** The same for the plan, with what it is right now. */
  shown: string;
  /** What became of the Node an earlier install recorded, for the plan; null when there is nothing to say. */
  earlier: string | null;
  /** What could switch the hub off later, for the user; null when nothing we know of. */
  note: string | null;
}

/** Why this Node can't be recorded, as a sentence; null when it can. */
function problem(command: NodeCommand, answer: NodeAnswer): string | null {
  const it = command === 'node' ? 'The node on PATH' : command;
  switch (answer.kind) {
    case 'absent':
      return command === 'node' ? 'There is no node on PATH here.' : `There is no file ${command}.${/\.exe$/i.test(command) ? '' : ' On Windows the name ends in .exe.'}`;
    case 'broken':
      return `${it} didn't answer like Node (${answer.why}).`;
    case 'launcher':
      return `${it} is a launcher: it starts the real Node as a second process, as Volta's does, and then the hub can't tell which session its hooks belong to.`;
    case 'node':
      return isOldNode(answer.version) ? `${it} is Node ${answer.version} here, and agent-hub needs Node ${MIN_NODE_MAJOR} or later.` : null;
  }
}

/** A folder named after a full version number: every version manager keeps its Nodes in one. */
const isVersioned = (file: string) => /\d+\.\d+\.\d+/.test(path.dirname(file));

interface Usable {
  command: NodeCommand;
  answer: Extract<NodeAnswer, { kind: 'node' }>;
}

/** Run a Node once: usable, or why not, as a sentence. */
function tryNode(deps: InstallDeps, cwd: string, node: string): Usable | string {
  const command = NodeCommand.safeParse(node);
  if (!command.success) return `${node} is neither "node" nor a full path.`;
  const answer = deps.askNode(command.data, cwd);
  const why = problem(command.data, answer);
  return answer.kind === 'node' && why === null ? { command: command.data, answer } : (why ?? `${node} can't be used.`);
}

/** `earlier`: the Node an earlier install recorded, as written in its settings file; null without one. */
export function chooseNode(deps: InstallDeps, cwd: string, wanted: NodeCommand | null, earlier: string | null): NodeChoice {
  // Keeping the default is no choice to report.
  const kept = earlier === null || (earlier !== 'node' && samePath(earlier, deps.node)) ? null : earlier;

  if (wanted !== null) {
    const tried = tryNode(deps, cwd, wanted);
    if (typeof tried !== 'string') return choice(tried, null);
    const without = kept === null || kept === wanted ? `record ${deps.node}` : `keep ${kept}`;
    throw new HubError('INVALID_INPUT', `${tried} Nothing was changed. Leave out --node to ${without}, or name another Node by its full path.`, { node: wanted });
  }

  let instead: string | null = null;
  if (kept !== null) {
    const tried = tryNode(deps, cwd, kept);
    if (typeof tried !== 'string') {
      const other = samePath(tried.answer.real, deps.node) ? '' : `; to use the one running this install: --node "${deps.node}"`;
      return choice(tried, `kept from the earlier install${other}`);
    }
    instead = `replaces the earlier install's Node: ${tried}`;
  }
  const tried = tryNode(deps, cwd, deps.node);
  if (typeof tried === 'string') {
    throw new HubError('EXTERNAL_FAILED', `${tried} Nothing was changed. Name a Node that works with --node <full path>.`, { node: deps.node });
  }
  return choice(tried, instead);
}

function choice({ command, answer }: Usable, earlier: string | null): NodeChoice {
  if (command === 'node') {
    return {
      command,
      earlier,
      shown: `node, looked up on PATH at every start (now ${answer.real}, Node ${answer.version})`,
      note: `note: hooks and the MCP server run whichever node PATH gives them. In a project where that is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
    };
  }
  if (!samePath(command, answer.real)) {
    return {
      command,
      earlier,
      shown: `${command} (now ${answer.real}, Node ${answer.version})`,
      note: `note: hooks and the MCP server run whatever ${command} leads to. While that is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
    };
  }
  return {
    command,
    earlier,
    shown: `${command} (Node ${answer.version})`,
    note: isVersioned(command) ? `note: ${command} belongs to one installed Node version; after removing that version, re-run hub install claude.` : null,
  };
}
