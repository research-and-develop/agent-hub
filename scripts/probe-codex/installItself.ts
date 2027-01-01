/**
 * `hub install codex`, built from src/, on a home that already has a config and a
 * hook of its own: what it writes, whether Codex then runs it, and whether an
 * uninstall leaves the home as it was.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bundle } from '../bundle.ts';
import type { Question } from './questions.ts';

interface Listed {
  data: { hooks: { key: string; eventName: string; handlerType: string; currentHash: string; trustStatus: string }[]; warnings: string[] }[];
}

const MARK = '# a comment of the user';
const USER_HOOKS = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'exit 0' }] }] } };

export const installItself: Question = async (open) => {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'hub-probe-dist-'));
  try {
    for (const f of await bundle('silent')) writeFileSync(path.join(dist, f.name), f.contents);
    const rig = await open({ events: [], script: () => ({ say: 'ok' }) });
    const at = { config: path.join(rig.home, 'config.toml'), hooks: path.join(rig.home, 'hooks.json') };
    const read = () => ({ config: readFileSync(at.config, 'utf8'), hooks: readFileSync(at.hooks, 'utf8') });
    const same = (a: ReturnType<typeof read>, b: ReturnType<typeof read>) => `config.toml ${a.config === b.config ? 'the same' : 'CHANGED'}, hooks.json ${a.hooks === b.hooks ? 'the same' : 'CHANGED'}`;
    const hub = (...args: string[]) =>
      new Promise<string>((done) => execFile(process.execPath, [path.join(dist, 'hub.js'), ...args], { env: rig.env, cwd: rig.work, windowsHide: true, timeout: 40_000 }, (e, out, err) => done(`${e ? `EXIT ${e.code}\n` : ''}${out}${err}`)));
    const list = async () => {
      const client = await rig.client();
      const { data } = await client.rpc<Listed>('hooks/list', { cwds: [rig.work] });
      await client.stop();
      return data.flatMap((d) => d.hooks);
    };
    const users = async () => (await list()).find((h) => h.handlerType === 'command');

    writeFileSync(at.hooks, `${JSON.stringify(USER_HOOKS, null, 2)}\n`);
    writeFileSync(at.config, `${MARK}\n${readFileSync(at.config, 'utf8')}${MARK}, at the end\n`);
    // What the user's approval of their own hook leaves in the config; in this throwaway home only.
    const own = await users();
    if (!own) throw new Error("the user's hook isn't listed");
    writeFileSync(at.config, `${read().config}\n[hooks.state.'${own.key}']\ntrusted_hash = "${own.currentHash}"\n`);
    const before = read();
    const findings = [`the user's hook before: ${(await users())?.trustStatus}`];

    const dry = await hub('install', 'codex', '--dry-run');
    findings.push(`--dry-run: ${dry.startsWith('EXIT') ? dry : 'exit 0'}; ${same(before, read())}`);
    const first = await hub('install', 'codex');
    const installed = read();
    const after = await list();
    findings.push(
      `install: ${first.startsWith('EXIT') ? first : 'exit 0'}; comments kept: ${installed.config.split(MARK).length - 1} of 2; the user's hook: ${after.find((h) => h.handlerType === 'command')?.trustStatus}`,
      `ours: ${after.filter((h) => h.handlerType === 'mcpTool').map((h) => `${h.eventName}=${h.trustStatus}`).join(', ')}; it says "${/\d+ hooks? waits? for your approval/.exec(first)?.[0] ?? 'NOTHING about approval'}"`,
    );
    const second = await hub('install', 'codex');
    findings.push(`again: ${second.includes('Already installed') ? 'nothing to change' : second}; ${same(installed, read())}`);
    await hub('install', 'codex', '--update');
    findings.push(`--update: ${same(installed, read())}`);
    findings.push(`hub status: ${/codex: .*approval/.exec(await hub('status'))?.[0] ?? 'NOTHING about approval'}`);

    const client = await rig.client();
    await client.turn(await client.thread({ cwd: rig.work }), 'hello');
    await client.stop();
    const given = JSON.stringify(rig.model.requests.at(-1)?.body.input ?? []);
    findings.push(`a turn with what was installed: the model is ${given.includes('you are `work-1`') ? '' : 'NOT '}told who it is`);

    const removed = await hub('uninstall', 'codex');
    findings.push(`uninstall: ${removed.startsWith('EXIT') ? removed : 'exit 0'}; against before: ${same(before, read())}; the user's hook: ${(await users())?.trustStatus}`);
    return { findings };
  } finally {
    rmSync(dist, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
};
