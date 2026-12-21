/**
 * Everything `hub install` / `hub uninstall` touch outside the process, as a
 * port so the commands are tested with fakes: the settings files, the
 * `claude` CLI, git's ignore rules, and where node and dist/ are.
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isGitIgnored } from '../../core/git';
import { nodeClaudeRunner, type ClaudeRunner } from './claudeCli';
import { nodeSettingsFs, type SettingsFs } from './settingsFile';

export interface InstallDeps {
  fs: SettingsFs;
  claude: ClaudeRunner;
  isGitIgnored(cwd: string, file: string): boolean;
  exists(file: string): boolean;
  /** The node executable hooks and the MCP server run with: `process.execPath`, never a shim. */
  node: string;
  /** Where dist/hook.js and dist/mcp.js are: beside the running dist/hub.js. */
  distDir: string;
  /** Claude Code's config dir: CLAUDE_CONFIG_DIR, else ~/.claude. */
  configDir: string;
}

export function defaultInstallDeps(env: NodeJS.ProcessEnv): InstallDeps {
  return {
    fs: nodeSettingsFs,
    claude: nodeClaudeRunner(env),
    isGitIgnored,
    exists: existsSync,
    node: process.execPath,
    distDir: path.dirname(path.resolve(process.argv[1] ?? '.')),
    configDir: env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude'),
  };
}
