import { registerAgent } from '../../core/agents/register';
import { RegisterInput } from '../../core/schemas';
import { defineTool } from '../defineTool';
import { TOOL } from '../../core/toolNames';

export const register = defineTool({
  name: TOOL.register,
  title: 'Register with the agent hub',
  description:
    "Set the name other agents on this machine address you by (use your session name) and say in one line what you are working on. Sessions usually join under a default name: call this to rename yourself, and again whenever your task changes. With no name yet, the other hub tools need this first.",
  input: RegisterInput,
  run(input, ctx) {
    const { agent, renamed, inherited } = registerAgent(ctx, input);
    return {
      name: agent.name,
      kind: agent.kind,
      task: agent.task,
      branch: agent.branch,
      renamed,
      inheritedQuestions: inherited,
      next: `Before editing a shared area, ${TOOL.checkConflicts} or ${TOOL.claim} it. If something you did not do looks wrong, ${TOOL.whoOwns} it and ${TOOL.ask}.`,
    };
  },
});
