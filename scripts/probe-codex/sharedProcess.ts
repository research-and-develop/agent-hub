/**
 * F0 question 5: two Codex windows on one shared background process, each started
 * with its own PROBE_CLIENT. Whose environment do their MCP servers get? Windows
 * only: a TUI needs a real console, and a hidden one is easy to get there.
 */
import { execFile } from 'node:child_process';

import { visible } from './lifecycle.ts';
import type { Question } from './questions.ts';
import { nap, until, type Rig } from './rig.ts';

/** Runs a program without blocking the other questions; its output, whatever its exit code. */
const run = (exe: string, args: string[], rig: Rig, env: Record<string, string> = {}) =>
  new Promise<string>((done) => execFile(exe, args, { env: { ...rig.env, ...env }, windowsHide: true, timeout: 20_000 }, (_error, stdout) => done(stdout.trim())));
const powershell = (script: string, rig: Rig, env?: Record<string, string>) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], rig, env);

const openWindow = async (rig: Rig, name: string) =>
  Number(await powershell(`(Start-Process -FilePath '${rig.exe}' -ArgumentList 'go' -WorkingDirectory '${rig.work}' -WindowStyle Hidden -PassThru).Id`, rig, { PROBE_CLIENT: name }));

/** Ends the shared process and its updater: both run from the copy Codex installed in this rig's home. */
async function stopShared(rig: Rig): Promise<void> {
  await run(rig.exe, ['app-server', 'daemon', 'stop'], rig);
  await powershell(`Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object { $_.ExecutablePath -like '*${rig.home.split(/[\\/]/).slice(-2).join('\\')}\\*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`, rig);
}

/** Answers the questions a first window would stop at: a new model's advert, and the sandbox setup. */
const NO_QUESTIONS = ['notice.model_migrations."gpt-5.5" = "gpt-6-sol"', 'sandbox_mode = "danger-full-access"', 'approval_policy = "never"'];

export const sharedProcess: Question = async (open) => {
  if (process.platform !== 'win32') return { findings: ['skipped: this question is scripted for Windows only'] };
  const rig = await open({ events: [], config: NO_QUESTIONS, script: ({ turn }) => (turn === 0 ? visible : { say: 'done' }) });
  const windows: number[] = []; // each sends a prompt that calls our tool: the second window's server starts only then
  const servers = () => rig.entries().filter((e) => e.ev === 'start');
  try {
    for (const name of ['A', 'B']) {
      windows.push(await openWindow(rig, name));
      await until(`the server of window ${name}`, () => servers().length >= windows.length, 20_000);
    }
    const got = servers();
    return {
      findings: [
        `both servers are children of one process: ${new Set(got.map((e) => e.ppid)).size === 1 && !windows.includes(got[0]?.ppid ?? 0)}`,
        `PROBE_CLIENT seen by the server of window A: ${got[0]?.vars?.PROBE_CLIENT ?? 'nothing'}, of window B: ${got[1]?.vars?.PROBE_CLIENT ?? 'nothing'}`,
      ],
    };
  } finally {
    for (const pid of windows) {
      try {
        process.kill(pid);
      } catch {
        // already gone
      }
    }
    await stopShared(rig);
    await nap(500);
  }
};
