/**
 * Projects that still have their own `--scope local` agent-hub MCP server,
 * read from Claude Code's state file (`~/.claude.json`: `projects.<folder>.
 * mcpServers`). After a user-scope install they have two installs: hooks can
 * run twice there, and the local server is used instead of the user one.
 * Read-only, best effort: the file is Claude Code's, so an entry in a shape
 * we don't know is skipped, and only its folder names are ever shown.
 */
import { z } from 'zod';

import { MCP_SERVER_NAME } from '../../adapters/claude/mcpServer';
import type { InstallDeps } from './deps';
import { samePath } from './where';

const State = z.looseObject({ projects: z.record(z.string(), z.unknown()) });
const Project = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()) });

/** Folders with a local install, except `here` (a scope move cleans that one) and folders that are gone. */
export function otherLocalInstalls(deps: InstallDeps, here: string | null): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(deps.fs.read(deps.stateFile).text ?? '{}');
  } catch {
    return [];
  }
  const state = State.safeParse(raw);
  if (!state.success) return [];
  return Object.entries(state.data.projects)
    .filter(([, value]) => {
      const project = Project.safeParse(value);
      return project.success && Object.hasOwn(project.data.mcpServers, MCP_SERVER_NAME);
    })
    .map(([folder]) => folder)
    .filter((folder) => (here === null || !samePath(folder, here)) && deps.exists(folder));
}
