/** Entry point of dist/hub.js. */
import { createHubContext } from '../core/context';
import { processIo } from './io';
import { main } from './main';

const ctx = createHubContext({ cwd: process.cwd(), env: process.env });
process.exitCode = await main(process.argv.slice(2), ctx, processIo);
