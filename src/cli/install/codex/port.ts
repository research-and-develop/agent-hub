/** What install, uninstall and `hub status` need of the `codex` CLI, as a port: tests use a fake (codexKit.ts). */
import { findCodex, runCodex, type CodexRun } from '../../../adapters/codex/codexCli';
import { openAppServer, type CodexApp } from './appServer';

export interface CodexPort {
  /** The codex executable, or null when there is none on PATH. */
  locate(): string | null;
  run(exe: string, args: readonly string[]): Promise<CodexRun>;
  /** A `codex app-server` in this home, with a time limit for each call. The caller closes it. */
  open(exe: string, home: string, timeoutMs: number): Promise<CodexApp>;
}

export const nodeCodex = (env: NodeJS.ProcessEnv): CodexPort => ({
  locate: () => findCodex(env),
  run: (exe, args) => runCodex(exe, args, { env, timeoutMs: 60_000 }),
  open: (exe, home, timeoutMs) => openAppServer(exe, { env, cwd: home, timeoutMs }),
});
