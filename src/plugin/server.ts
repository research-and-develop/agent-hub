/** Entry of dist/opencode-server.js: `server.js` of the plugin folder that `hub install opencode` makes. */
// @ts-expect-error -- it exists only beside the installed file; importing it makes OpenCode reload the plugin when it changes
import config from './config.json' with { type: 'json' };

import { createPlugin } from './plugin';

export default createPlugin(config);
