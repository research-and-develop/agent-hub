import { registerAgent } from '../../core/agents/register';
import { RegisterInput, type NameSource } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

/** Why the name asked for wasn't taken: the user chose this one. */
const kept = (name: string, from: NameSource | null) =>
  `Your name stays ${name}: ${from === 'env' ? 'the user set it with AGENT_HUB_NAME' : "it is this session's name in its CLI, which the hub follows, and the user can change it there"}. Your task is recorded.`;

export const register = defineTool({
  name: TOOL.register,
  title: 'Register with the agent hub',
  description:
    "Set the name other agents on this machine address you by (use your session name) and say in one line what you are working on. Sessions usually join under a default name: call this to rename yourself, and again whenever your task changes. A name the user gave this session stays; then only the task changes. With no name yet, the other hub tools need this first.",
  input: RegisterInput,
  run(input, ctx) {
    const result = registerAgent(ctx, input);
    const { agent, renamed, inherited } = result;
    return {
      name: agent.name,
      ...(result.kept ? { note: kept(agent.name, agent.name_from) } : {}),
      kind: agent.kind,
      task: agent.task,
      branch: agent.branch,
      renamed,
      inheritedQuestions: inherited,
      next: `Before editing a shared area, ${TOOL.checkConflicts} or ${TOOL.claim} it. If something you did not do looks wrong, ${TOOL.whoOwns} it and ${TOOL.ask}.`,
    };
  },
});
