/** What a session says it works on, and the text that stands there until it says so. */
import { TaskSummary } from '../schemas';
import { TOOL } from '../toolNames';

/** The task recorded when a session joins before `register` was called. */
export const AUTO_TASK = TaskSummary.parse(`(no task given yet — call ${TOOL.register} to describe it)`);

/** The task to tell other agents; null when none was given: the stand-in is advice to its own session only. */
export const givenTask = (task: TaskSummary): TaskSummary | null => (task === AUTO_TASK ? null : task);
