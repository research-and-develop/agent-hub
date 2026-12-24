/**
 * Which Node the hooks and the MCP server run with.
 *
 * Default: the Node running this install, links resolved (`deps.node`). A
 * version manager's link moves, per shell (fnm) or for the whole machine (NVM
 * for Windows), and the hub needs Node 24: following the link would switch the
 * hub off in every project pinned to an older one. `--node` records something
 * else: `node`, looked up on PATH at every start, or a path exactly as given.
 *
 * Whatever is recorded is run once first (askNode.ts). A launcher is refused
 * because Claude Code must be the parent of our MCP server: that is how hooks
 * find their session (adapters/claude/harnessPid.ts).
 */
import path from 'node:path';

import { HubError } from '../../core/errors';
import { MIN_NODE_MAJOR, isOldNode } from '../../core/nodeVersion';
import type { NodeCommand } from '../../core/schemas';
import type { NodeAnswer } from './askNode';
import type { InstallDeps } from './deps';
import { samePath } from './where';

export interface NodeChoice {
  /** What the hooks and the MCP entry record. */
  command: NodeCommand;
  /** The same for the plan, with what it is right now. */
  shown: string;
  /** What could switch the hub off later, for the user; null when nothing we know of. */
  note: string | null;
}

/** Why this Node can't be recorded, as a sentence; null when it can. */
function problem(command: NodeCommand, answer: NodeAnswer): string | null {
  const it = command === 'node' ? 'The node on PATH' : command;
  switch (answer.kind) {
    case 'absent':
      return command === 'node' ? 'There is no node on PATH here.' : `There is no file ${command}. On Windows the name ends in .exe.`;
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

export function chooseNode(deps: InstallDeps, cwd: string, wanted: NodeCommand | null): NodeChoice {
  const command = wanted ?? deps.node;
  const answer = deps.askNode(command, cwd);
  const why = problem(command, answer);
  if (why !== null || answer.kind !== 'node') {
    throw wanted === null
      ? new HubError('EXTERNAL_FAILED', `${why} Nothing was changed. Name a Node that works with --node <full path>.`, { node: command })
      : new HubError('INVALID_INPUT', `${why} Nothing was changed. Leave out --node to record ${deps.node}, or name another Node by its full path.`, { node: command });
  }
  if (command === 'node') {
    return {
      command,
      shown: `node, looked up on PATH at every start (now ${answer.real}, Node ${answer.version})`,
      note: `note: hooks and the MCP server run whichever node PATH gives them. In a project where that is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
    };
  }
  if (!samePath(command, answer.real)) {
    return {
      command,
      shown: `${command} (now ${answer.real}, Node ${answer.version})`,
      note: `note: hooks and the MCP server run whatever ${command} leads to. While that is older than Node ${MIN_NODE_MAJOR}, the hub is off.`,
    };
  }
  return {
    command,
    shown: `${command} (Node ${answer.version})`,
    note: isVersioned(command) ? `note: ${command} belongs to one installed Node version; after removing that version, re-run hub install claude.` : null,
  };
}
