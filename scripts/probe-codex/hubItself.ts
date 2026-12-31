/**
 * The hub's own MCP server under a real Codex: built from src/ into a temp folder,
 * never dist/. Another agent (a second server process) sends messages; what
 * the fake model is then given shows whether the hooks delivered them.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { bundle } from '../bundle.ts';
import { addFile } from './lifecycle.ts';
import type { Question } from './questions.ts';
import { nap, until, type Rig } from './rig.ts';

/** An agent of another harness on the rig's hub, in the same repo. */
async function peer(rig: Rig, script: string) {
  const child = spawn(process.execPath, [script], { cwd: rig.work, env: { ...rig.env, AGENT_HUB_NAME: 'asker' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map<number, (result: unknown) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line) as { id: number; result?: unknown };
    waiting.get(m.id)?.(m.result);
  });
  let last = 0;
  const write = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const rpc = (method: string, params: object) => new Promise<unknown>((resolve) => {
    waiting.set(++last, resolve);
    write({ id: last, method, params });
  });
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'peer', version: '1' } });
  write({ method: 'notifications/initialized' });
  const call = async (name: string, args: object = {}) => ((await rpc('tools/call', { name, arguments: args })) as { content: { text: string }[] }).content[0]?.text ?? '';
  return { call, stop: () => void child.kill() };
}

/** One free file, one the other agent claims. */
const TWO_FILES = '*** Begin Patch\n*** Add File: free.txt\n+x\n*** Add File: claimed.txt\n+x\n*** End Patch\n';

/** The server started with `--no-wake`: an idle session is left alone, and others are told so. */
export const hubNoWake: Question = async (open) => {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-dist-'));
  let other: Awaited<ReturnType<typeof peer>> | undefined;
  try {
    for (const f of await bundle('silent')) writeFileSync(path.join(dist, f.name), f.contents);
    const script = path.join(dist, 'mcp.js');
    const rig = await open({ server: { name: 'agent-hub', script, tool: 'codex_hook', args: ['--no-wake'] }, script: () => ({ say: 'ok' }) });
    const client = await rig.client();
    await client.turn(await client.thread({ cwd: rig.work }), 'hello');
    other = await peer(rig, script);
    await nap(2_500);
    const told = await other.call('hub_send', { to: 'work-1', kind: 'question', body: 'WAKE-UP?' });
    const requests = rig.model.requests.length;
    await nap(13_000); // longer than Codex takes to look at its queue
    return { findings: [`the other agent is told "${/can't be woken now/.exec(told)?.[0] ?? told}"; turns started in 13 s: ${rig.model.requests.length - requests}`] };
  } finally {
    other?.stop();
    setTimeout(() => rmSync(dist, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), 0);
  }
};

export const hub: Question = async (open) => {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-dist-'));
  let other: Awaited<ReturnType<typeof peer>> | undefined;
  try {
    for (const f of await bundle('silent')) writeFileSync(path.join(dist, f.name), f.contents);
    const script = path.join(dist, 'mcp.js');
    const rig = await open({
      server: { name: 'agent-hub', script, tool: 'codex_hook' },
      script: ({ last, afterTool }) => {
        if (afterTool) return { say: 'ok' };
        if (last === 'work') return { patch: addFile('a.txt'), afterMs: 1_500 };
        if (last === 'patch') return { patch: TWO_FILES };
        if (last === 'shell') return { call: 'exec_command', args: { cmd: `cd sub && apply_patch <<'EOF'\n${addFile('claimed.txt')}EOF` } };
        return { say: 'ok' };
      },
    });
    execFileSync('git', ['init', '-q', rig.work]);
    mkdirSync(path.join(rig.work, 'sub'));
    other = await peer(rig, script);
    const client = await rig.client();
    const thread = await client.thread({ cwd: rig.work, sandbox: 'danger-full-access', approvalPolicy: 'never' });
    /** What the model was given in the requests from `from` on that holds `text`: the role it came with, and in how many items. */
    const given = (from: number, text: string) => {
      const items = (rig.model.requests.slice(from).at(-1)?.body.input ?? []).filter((x) => JSON.stringify(x).includes(text));
      return items.length === 0 ? 'NOT given to the model' : `given to the model ${items.length} time(s), as ${[...new Set(items.map((x) => x.role ?? x.type))].join(', ')}`;
    };
    const there = (...files: string[]) => files.map((f) => `${f} ${existsSync(path.join(rig.work, f)) ? 'written' : 'not written'}`).join(', ');
    const findings: string[] = [];
    await client.turn(thread, 'hello');
    findings.push(`SessionStart: "you are \`work-1\`" ${given(0, 'you are `work-1`')}`);
    findings.push(`the other agent sees it: ${(await other.call('hub_list_agents')).includes('work-1')}`);

    let from = rig.model.requests.length;
    await other.call('hub_send', { to: 'work-1', kind: 'notice', body: 'BEFORE-THE-PROMPT' });
    await client.turn(thread, 'again');
    findings.push(`UserPromptSubmit: a notice ${given(from, 'BEFORE-THE-PROMPT')}`);

    from = rig.model.requests.length;
    const turn = await client.start(thread, 'work');
    await until('the model request', () => rig.model.requests.length > from);
    await other.call('hub_send', { to: 'work-1', kind: 'notice', body: 'DURING-THE-TURN' });
    await client.ended(turn);
    findings.push(`PostToolUse: a notice sent during the turn ${given(from, 'DURING-THE-TURN')}; its patch, claimed by nobody: ${there('a.txt')}`);

    await other.call('hub_send', { to: 'work-1', kind: 'question', body: 'WHOSE-LOCK?' });
    from = rig.model.requests.length;
    await client.turn(thread, 'stop now');
    findings.push(`Stop: a waiting question made ${rig.model.requests.length - from} model requests of a turn that takes 1; "before you stop" ${given(from, 'before you stop')}`);
    from = rig.model.requests.length;
    await client.turn(thread, 'stop again');
    findings.push(`the same question at the next Stop: ${rig.model.requests.length - from} request(s)`);

    await other.call('hub_claim', { target: 'claimed.txt', reason: 'PROBE-CLAIM' });
    from = rig.model.requests.length;
    await client.turn(thread, 'patch');
    findings.push(`PreToolUse: a patch of two files, one claimed by the other agent: ${there('free.txt', 'claimed.txt')}; the reason ${given(from, 'PROBE-CLAIM')}`);

    await other.call('hub_claim', { target: 'sub/claimed.txt', reason: 'PROBE-SUB' });
    from = rig.model.requests.length;
    await client.turn(thread, 'shell');
    findings.push(`a patch inside a shell command, after \`cd sub\`: ${there('sub/claimed.txt')}; the reason ${given(from, 'PROBE-SUB')}`);

    from = rig.model.requests.length;
    const t0 = Date.now();
    await nap(2_500); // the turn has ended: the waker now waits
    findings.push(`idle: the other agent is told "${/woken for it if idle/.exec(await other.call('hub_send', { to: 'work-1', kind: 'question', body: 'WAKE-UP?' }))?.[0] ?? 'NOTHING about a wake'}"`);
    const sentAt = Date.now();
    const woken = await until('the wake', () => rig.model.requests.slice(from).find((r) => r.last.startsWith('[agent-hub] Automatic message, not from the user')), 20_000).catch(() => null);
    findings.push(woken ? `Codex started a turn ${((woken.at - sentAt) / 1000).toFixed(1)} s after the question; the question's own words came ${given(from, 'WAKE-UP?')}` : `NO turn within ${Date.now() - t0} ms`);
    await nap(4_000);
    findings.push(`model requests of that turn: ${rig.model.requests.length - from}`);
    return { findings };
  } finally {
    other?.stop();
    setTimeout(() => rmSync(dist, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }), 0);
  }
};
