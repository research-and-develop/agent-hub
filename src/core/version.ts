// A NAMED import, so esbuild tree-shakes package.json down to this one field
// instead of bundling the whole manifest into every entry point.
import { version } from '../../package.json';

/** This build's version, as reported to MCP clients and by `hub --version`. */
export const HUB_VERSION: string = version;
