/**
 * Which build of the MCP server a file is: a hash of its content, so two
 * builds of the same code are the same build, and a change that only touches
 * the hooks or the CLI asks nobody to restart.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { ServerBuild } from './schemas';

/** Null when the file can't be read: the build is then unknown, never an error. */
export function serverBuildOf(file: string): ServerBuild | null {
  try {
    return ServerBuild.parse(createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12));
  } catch {
    return null;
  }
}
