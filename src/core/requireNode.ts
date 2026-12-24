/**
 * Imported first by dist/mcp.js and dist/hub.js: on a Node too old for the
 * hub it says so in one line and stops, before anything else runs.
 */
import { writeSync } from 'node:fs';

import { oldNodeLine } from './nodeVersion';

const line = oldNodeLine(process.versions.node, process.execPath);
if (line !== null) {
  writeSync(2, line + '\n');
  process.exit(1);
}
