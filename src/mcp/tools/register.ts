import { registerAgent } from '../../core/agents/register';
import { RegisterInput } from '../../core/schemas';
import { defineTool } from '../defineTool';

export const register = defineTool({
  name: 'register',
  title: 'Register with the agent hub',
  description:
    "Join the repo's agent hub under a name other agents can address (use your session name) and say in one line what you are working on. Call once at the start, and again whenever your task changes. Everything else in the hub needs it.",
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
      next: 'Before editing a shared area, check_conflicts or claim it. If something you did not do looks wrong, who_owns it and ask.',
    };
  },
});
