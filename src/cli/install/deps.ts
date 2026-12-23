/**
 * Everything `hub install` / `hub uninstall` touch outside the process, as a
 * port so the commands are tested with fakes: the settings files, the
 * `claude` CLI, git's ignore rules, and where node and dist/ are.
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { serverBuildOf } from '../../core/build';
import { isGitIgnored } from '../../core/git';
import type { ServerBuild } from '../../core/schemas';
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
  /** The build of the mcp.js in `distDir`: what a session started now would run. Null when it can't be read. */
  installedBuild(): ServerBuild | null;
  /** Claude Code's config dir: CLAUDE_CONFIG_DIR, else ~/.claude. */
  configDir: string;
  /** Claude Code's state file (MCP servers per project): `.claude.json` in CLAUDE_CONFIG_DIR, else in the home folder. */
  stateFile: string;
}

export function defaultInstallDeps(env: NodeJS.ProcessEnv): InstallDeps {
  const distDir = path.dirname(path.resolve(process.argv[1] ?? '.'));
  const customDir = env.CLAUDE_CONFIG_DIR?.trim();
  return {
    fs: nodeSettingsFs,
    claude: nodeClaudeRunner(env),
    isGitIgnored,
    exists: existsSync,
    node: process.execPath,
    distDir,
    installedBuild: () => serverBuildOf(path.join(distDir, 'mcp.js')),
    configDir: customDir || path.join(os.homedir(), '.claude'),
    stateFile: path.join(customDir || os.homedir(), '.claude.json'),
  };
}
