/**
 * Everything `hub install` / `hub uninstall` touch outside the process, as a
 * port so the commands are tested with fakes: the settings files, the
 * `claude` and `codex` CLIs, git's ignore rules, which Node runs, and where dist/ is.
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { serverBuildOf } from '../../core/build';
import { isGitIgnored } from '../../core/git';
import { NodeCommand, type ServerBuild } from '../../core/schemas';
import { askNode, realNode, type NodeAnswer } from './askNode';
import { nodeClaudeRunner, type ClaudeRunner } from './claudeCli';
import { nodeCodex, type CodexPort } from './codex/port';
import { nodeSettingsFs, type SettingsFs } from './settingsFile';

export interface InstallDeps {
  fs: SettingsFs;
  claude: ClaudeRunner;
  isGitIgnored(cwd: string, file: string): boolean;
  exists(file: string): boolean;
  /** The Node running this install, links resolved: what a first install records unless `--node` names another (chooseNode.ts). */
  node: NodeCommand;
  /** Runs a Node once and says what it is. */
  askNode(command: NodeCommand, cwd: string): NodeAnswer;
  /** Where dist/hook.js and dist/mcp.js are: beside the running dist/hub.js. */
  distDir: string;
  /** The build of the mcp.js in `distDir`: what a session started now would run. Null when it can't be read. */
  installedBuild(): ServerBuild | null;
  /** Claude Code's config dir: CLAUDE_CONFIG_DIR, else ~/.claude. */
  configDir: string;
  /** Claude Code's state file (MCP servers per project): `.claude.json` in CLAUDE_CONFIG_DIR, else in the home folder. */
  stateFile: string;
  codex: CodexPort;
  /** Codex's home: CODEX_HOME, else ~/.codex. */
  codexHome: string;
}

export function defaultInstallDeps(env: NodeJS.ProcessEnv): InstallDeps {
  const distDir = path.dirname(path.resolve(process.argv[1] ?? '.'));
  const customDir = env.CLAUDE_CONFIG_DIR?.trim();
  return {
    fs: nodeSettingsFs,
    claude: nodeClaudeRunner(env),
    isGitIgnored,
    exists: existsSync,
    node: NodeCommand.parse(realNode(process.execPath)),
    askNode: (command, cwd) => askNode(command, cwd, env),
    distDir,
    installedBuild: () => serverBuildOf(path.join(distDir, 'mcp.js')),
    configDir: customDir || path.join(os.homedir(), '.claude'),
    stateFile: path.join(customDir || os.homedir(), '.claude.json'),
    codex: nodeCodex(env),
    codexHome: env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'),
  };
}
