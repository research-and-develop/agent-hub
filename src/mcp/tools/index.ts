/**
 * Every MCP tool the server exposes. One file per tool in this directory;
 * tools.test.ts fails if a tool file is not listed here.
 */
import type { HubTool } from '../defineTool';
import { ask } from './ask';
import { checkConflicts } from './checkConflicts';
import { claim } from './claim';
import { hubStatus } from './hubStatus';
import { inbox } from './inbox';
import { listAgents } from './listAgents';
import { readMessages } from './readMessages';
import { register } from './register';
import { release } from './release';
import { reply } from './reply';
import { send } from './send';
import { whoOwns } from './whoOwns';
import { withdraw } from './withdraw';

export const TOOLS: readonly HubTool[] = [
  register,
  listAgents,
  whoOwns,
  checkConflicts,
  claim,
  release,
  send,
  ask,
  reply,
  withdraw,
  inbox,
  readMessages,
  hubStatus,
];
