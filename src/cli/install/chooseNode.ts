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
 * find their session (adapters/claude/harnessPid.ts). Codex doesn't need that; the
 * rule is the same there so that there is one.
 */
import path from 'node:path';

import { HubError } from '../../core/errors';
import { MIN_NODE_MAJOR, isOldNode } from '../../core/nodeVersion';
import { NodeCommand } from '../../core/schemas';
import type { NodeAnswer } from './askNode';
import type { InstallDeps } from './deps';
import { samePath } from './where';

/** What differs per agent: only words. */
export interface NodeUser {
  /** The command to run again. */
  install: string;
  /** Why a launcher won't do; ends the sentence "… starts the real Node as a second process, as Volta's does". */
  launcher: string;
  /** Whose PATH finds a bare `node`, as the start of a note. */
  onPath: string;
}

export const CLAUDE_NODE: NodeUser = {
  install: 'hub install claude',
  launcher: ", and then the hub can't tell which session its hooks belong to.",
  onPath: `hooks and the MCP server run whichever node PATH gives them. In a project where that is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
};

/** Its windows share one process, and their servers get that one's environment (seen on 0.180.0). */
export const CODEX_NODE: NodeUser = {
  install: 'hub install codex',
  launcher: '. Agent-hub records only the real one.',
  onPath: `Codex's windows share one background process, which keeps the PATH of the window that started it. That PATH decides which node runs the hub; while it is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
};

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
function problem(command: NodeCommand, answer: NodeAnswer, user: NodeUser): string | null {
  const it = command === 'node' ? 'The node on PATH' : command;
  switch (answer.kind) {
    case 'absent':
      return command === 'node' ? 'There is no node on PATH here.' : `There is no file ${command}.${/\.exe$/i.test(command) ? '' : ' On Windows the name ends in .exe.'}`;
    case 'broken':
      return `${it} didn't answer like Node (${answer.why}).`;
    case 'launcher':
      return `${it} is a launcher: it starts the real Node as a second process, as Volta's does${user.launcher}`;
    case 'node':
      return isOldNode(answer.version) ? `${it} is Node ${answer.version} here, and agent-hub needs Node ${MIN_NODE_MAJOR} or later.` : null;
  }
}

/** A folder named after a full version number: every version manager keeps its Nodes in one. */
const isVersioned = (file: string) => /\d+\.\d+\.\d+/.test(path.dirname(file));

type NodeDeps = Pick<InstallDeps, 'node' | 'askNode'>;

interface Usable {
  command: NodeCommand;
  answer: Extract<NodeAnswer, { kind: 'node' }>;
}

/** Run a Node once: usable, or why not, as a sentence. */
function tryNode(deps: NodeDeps, cwd: string, node: string, user: NodeUser): Usable | string {
  const command = NodeCommand.safeParse(node);
  if (!command.success) return `${node} is neither "node" nor a full path.`;
  const answer = deps.askNode(command.data, cwd);
  const why = problem(command.data, answer, user);
  return answer.kind === 'node' && why === null ? { command: command.data, answer } : (why ?? `${node} can't be used.`);
}

/** `earlier`: the Node an earlier install recorded, as written in its settings file; null without one. */
export function chooseNode(deps: NodeDeps, cwd: string, wanted: NodeCommand | null, earlier: string | null, user: NodeUser): NodeChoice {
  // Keeping the default is no choice to report.
  const kept = earlier === null || (earlier !== 'node' && samePath(earlier, deps.node)) ? null : earlier;

  if (wanted !== null) {
    const tried = tryNode(deps, cwd, wanted, user);
    if (typeof tried !== 'string') return choice(tried, null, user);
    const without = kept === null || kept === wanted ? `record ${deps.node}` : `keep ${kept}`;
    throw new HubError('INVALID_INPUT', `${tried} Nothing was changed. Leave out --node to ${without}, or name another Node by its full path.`, { node: wanted });
  }

  let instead: string | null = null;
  if (kept !== null) {
    const tried = tryNode(deps, cwd, kept, user);
    if (typeof tried !== 'string') {
      const other = samePath(tried.answer.real, deps.node) ? '' : `; to use the one running this install: --node "${deps.node}"`;
      return choice(tried, `kept from the earlier install${other}`, user);
    }
    instead = `replaces the earlier install's Node: ${tried}`;
  }
  const tried = tryNode(deps, cwd, deps.node, user);
  if (typeof tried === 'string') {
    throw new HubError('EXTERNAL_FAILED', `${tried} Nothing was changed. Name a Node that works with --node <full path>.`, { node: deps.node });
  }
  return choice(tried, instead, user);
}

function choice({ command, answer }: Usable, earlier: string | null, user: NodeUser): NodeChoice {
  if (command === 'node') {
    return {
      command,
      earlier,
      shown: `node, looked up on PATH at every start (now ${answer.real}, Node ${answer.version})`,
      note: `note: ${user.onPath}`,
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
    note: isVersioned(command) ? `note: ${command} belongs to one installed Node version; after removing that version, re-run ${user.install}.` : null,
  };
}
