/**
 * Imported first by dist/hook.js: on a Node too old for the hub nothing else
 * may run. The hook still fails open (exit 0). Only the session start says why
 * the hub is off, to the user: the other hooks run on every tool call.
 */
import { tellUser } from '../adapters/claude/output';
import { oldNodeLine } from '../core/nodeVersion';
import { answerAndExit } from './io';

const line = oldNodeLine(process.versions.node, process.execPath);
if (line !== null) {
  const [agent, event] = process.argv.slice(2);
  answerAndExit(agent === 'claude' && event === 'session-start' ? JSON.stringify(tellUser(line)) : null);
}
