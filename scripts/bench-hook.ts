/**
 * Hook latency (non-gating): runs the built dist/hook.js the way Claude Code
 * does (a fresh `node` process, payload on stdin) and prints median and p95
 * of 30 runs for: bare node, the hook with no hub DB, the hook with a DB, and
 * the edit gate (PreToolUse) with a DB and nothing claimed.
 * Usage: npm run build && npm run bench:hook
 *
 * Runs under Node's type stripping: erasable TS only, no project imports.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(root, 'dist', 'hook.js');
const hub = path.join(root, 'dist', 'hub.js');
if (!existsSync(hook) || !existsSync(hub)) {
  process.stderr.write('dist/hook.js or dist/hub.js missing: run "npm run build" first.\n');
  process.exit(1);
}

const RUNS = 30;
const WARMUP = 3;
const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-bench-'));
const fixture = path.join(root, 'src', 'adapters', 'claude', 'fixtures', '2.1.352', 'post-tool-use.bash.json');
const payload = JSON.stringify({ ...JSON.parse(readFileSync(fixture, 'utf8')), cwd: dir });
// The edit gate needs a worktree: a minimal `.git` the hook's filesystem walk accepts.
mkdirSync(path.join(dir, '.git'));
writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
const editFixture = path.join(root, 'src', 'adapters', 'claude', 'fixtures', '2.1.352', 'pre-tool-use.edit.json');
const editPayload = JSON.stringify({
  ...JSON.parse(readFileSync(editFixture, 'utf8')),
  cwd: dir,
  tool_input: { file_path: path.join(dir, 'src', 'x.ts'), old_string: 'a', new_string: 'b' },
});

function time(args: string[], env: NodeJS.ProcessEnv, input: string): number {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, args, { env, input, encoding: 'utf8' });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  if (r.stdout.trim() !== '') throw new Error(`unexpected stdout: ${r.stdout}`);
  return ms;
}

function measure(label: string, args: string[], env: NodeJS.ProcessEnv, input = ''): void {
  for (let i = 0; i < WARMUP; i++) time(args, env, input);
  const ms = Array.from({ length: RUNS }, () => time(args, env, input)).sort((a, b) => a - b);
  const at = (q: number) => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)] ?? NaN;
  process.stdout.write(`${label.padEnd(22)} median ${at(0.5).toFixed(1).padStart(6)} ms   p95 ${at(0.95).toFixed(1).padStart(6)} ms\n`);
}

try {
  const base = { ...process.env, CLAUDE_PID: '4242', AGENT_HUB_LOG_LEVEL: 'silent' };
  const withDb = { ...base, AGENT_HUB_DB: path.join(dir, 'hub.db') };
  const created = spawnSync(process.execPath, [hub, 'status'], { env: withDb, encoding: 'utf8' });
  if (created.status !== 0) throw new Error(`could not create the hub DB: ${created.stderr}`);

  process.stdout.write(`node ${process.version}, ${os.platform()} ${os.release()}, ${os.cpus()[0]?.model ?? 'cpu?'}\n`);
  measure('bare node', ['-e', ''], base);
  measure('hook, no hub DB', [hook, 'claude', 'post-tool-use'], { ...base, AGENT_HUB_DB: path.join(dir, 'missing.db') }, payload);
  measure('hook, with hub DB', [hook, 'claude', 'post-tool-use'], withDb, payload);
  measure('edit gate, with hub DB', [hook, 'claude', 'pre-tool-use'], withDb, editPayload);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
