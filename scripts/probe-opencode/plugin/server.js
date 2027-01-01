/**
 * The plugin the probe gives OpenCode: it logs what its hooks and events get, one
 * JSON line each, and does what the `config.json` beside it says (written by the
 * rig). Plain JavaScript, as OpenCode loads it from a plugin folder. Options:
 *
 * - `stepNote`: added as a message at the first step of a turn
 * - `holdOn`: a session whose messages contain this is held once when it goes idle
 * - `refuse`: an edit whose input contains this is refused; `editNote`: added to the result of any other
 * - `system`: added to the system prompt
 * - `lateToolMs`: a tool is added this long after loading; `waitForTool`: the prompt hook waits for it
 * - `look`: asks OpenCode about every session that is made
 * - `wakeAfter`: `{ text, description, ms }` sends this once, so long after the first turn ended
 * - `child`: `{ node, script }` starts an MCP server and measures it, twice
 */
import { appendFileSync } from 'node:fs';

import config from './config.json' with { type: 'json' };

const log = (ev, entry = {}) => appendFileSync(process.env.PROBE_LOG, `${JSON.stringify({ t: Date.now(), pid: process.pid, ev, ...entry })}\n`);
const nothing = { type: 'object', properties: {}, additionalProperties: false };
const EDITS = ['write', 'edit', 'patch'];

/** New for every evaluation of this file; `shared` is one object per process. */
const evaluation = Math.random().toString(36).slice(2, 8);
const shared = (globalThis[Symbol.for('agent-hub.probe')] ??= { boots: 0, by: evaluation });

const sleep = (ms, signal) =>
  new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), done()));
  });

const rpc = {
  id: 'hub-probe',
  methods: {
    watch: {
      input: { type: 'object', properties: { ms: { type: 'number' }, window: { type: 'number' }, sessions: { type: 'array', items: { type: 'string' } } }, required: ['ms'], additionalProperties: false },
      output: { type: 'object', properties: { held: { type: 'number' } }, additionalProperties: false },
    },
  },
  events: {},
};

async function measureChild({ node, script }, cwd) {
  const { spawn } = await import('node:child_process');
  const { createInterface } = await import('node:readline');
  const t0 = performance.now();
  const child = spawn(node, [script], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: process.env });
  const waiting = new Map();
  let last = 0;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m.result);
  });
  const write = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const call = (method, params) => new Promise((done) => (waiting.set(++last, done), write({ id: last, method, params })));
  await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'hub-probe', version: '1' } });
  const startedMs = performance.now() - t0;
  write({ method: 'notifications/initialized' });
  const { tools } = await call('tools/list', {});
  const trips = [];
  for (let i = 0; i < 200; i++) {
    const t = performance.now();
    await call('ping', {});
    trips.push(performance.now() - t);
  }
  trips.sort((a, b) => a - b);
  log('child', { child: child.pid, startedMs, tools: tools.length, medianMs: trips[100] });
}

export default {
  id: 'hub-probe',
  async setup(ctx) {
    const me = ++shared.boots;
    const dir = ctx.location.directory;
    const note = (ev, entry) => log(ev, { me, dir, ...entry });
    note('setup', { evaluation, sharedBy: shared.by, version: ctx.app.version, bun: globalThis.Bun?.version ?? null, config });

    await ctx.rpc.register(rpc, {
      watch: async ({ ms, window, sessions }, { signal }) => {
        const t = Date.now();
        note('watch', { window, sessions });
        await sleep(ms, signal);
        note('watch-over', { window, held: Date.now() - t, aborted: signal.aborted });
        return { held: Date.now() - t };
      },
    });

    const tool = (name, execute, input = nothing) =>
      ctx.tool.transform((tools) => tools.add({ name, description: `${name} of the probe`, input, options: { codemode: false }, execute }));
    await tool('probe_who', async (_input, call) => (note('who', { s: call.sessionID }), { content: `you are ${call.sessionID}` }));
    await tool(
      'probe_long',
      async ({ ms }, call) => {
        const t = Date.now();
        await sleep(ms, call.signal);
        note('long', { ms: Date.now() - t, aborted: call.signal.aborted });
        return { content: 'long call done' };
      },
      { type: 'object', properties: { ms: { type: 'number' } }, required: ['ms'] },
    );
    const late = config.lateToolMs === undefined ? null : sleep(config.lateToolMs).then(() => tool('probe_late', async () => ({ content: 'late' })));

    await ctx.session.hook('prompt', async (e) => {
      note('prompt', { s: e.sessionID });
      if (config.waitForTool) await late;
    });
    await ctx.session.hook('context', (e) => {
      note('context', { s: e.sessionID });
      if (config.system) e.system.push({ type: 'text', text: config.system });
    });
    await ctx.session.hook('experimental.step', (e) => {
      note('step', { s: e.sessionID, first: e.first });
      if (e.first && config.stepNote) e.messages.push({ text: config.stepNote, description: 'agent-hub: 1 message' });
    });
    await ctx.session.hook('compaction', (e) => note('compaction', { s: e.sessionID }));
    const held = new Set();
    await ctx.session.hook('experimental.idle', async (e) => {
      note('idle', { s: e.sessionID, background: e.background.map((b) => b.kind) });
      if (!config.holdOn || held.has(e.sessionID)) return;
      if (!JSON.stringify(await ctx.session.context({ sessionID: e.sessionID })).includes(config.holdOn)) return;
      held.add(e.sessionID);
      await ctx.session.synthetic({ sessionID: e.sessionID, text: 'HOLD-NOTE', description: 'agent-hub: a question is waiting' });
    });
    note('unknown-hook', { error: await ctx.session.hook('experimental.nothing', () => {}).then(() => null, String) });

    await ctx.tool.hook('execute.before', (e) => {
      note('before', { s: e.sessionID, tool: e.tool, codemode: e.codemode, input: e.input });
      if (config.refuse && EDITS.includes(e.tool) && JSON.stringify(e.input).includes(config.refuse)) throw new Error('PROBE-REFUSAL: claimed by another agent');
    });
    await ctx.tool.hook('execute.after', (e) => {
      note('after', { s: e.sessionID, tool: e.tool, status: e.status });
      if (!config.editNote || e.status !== 'completed' || !EDITS.includes(e.tool)) return;
      const { content } = e.result;
      e.result = { ...e.result, content: [...(Array.isArray(content) ? content : [{ type: 'text', text: String(content) }]), { type: 'text', text: config.editNote }] };
    });

    const events = new AbortController();
    (async () => {
      for await (const e of ctx.event.subscribe({ signal: events.signal })) {
        if (!/^session\.(created|forked|moved|execution\.)/.test(e.type)) continue;
        note('event', { type: e.type, s: e.data?.sessionID, location: e.location?.directory ?? null, metadata: e.metadata, data: e.type === 'session.moved' ? e.data : undefined });
        if (config.wakeAfter && e.type === 'session.execution.succeeded' && !shared.woke) {
          shared.woke = true;
          const { ms, ...message } = config.wakeAfter;
          setTimeout(() => void ctx.session.synthetic({ sessionID: e.data.sessionID, ...message }), ms);
        }
        if (config.look && (e.type === 'session.created' || e.type === 'session.forked')) note('looked', { session: await ctx.session.get({ sessionID: e.data.sessionID }).catch(String) });
      }
    })().catch(() => undefined);

    if (config.child) void measureChild(config.child, dir).then(() => measureChild(config.child, dir)).catch((e) => note('child-error', { error: String(e) }));
    return () => {
      events.abort();
      note('cleanup');
    };
  },
};
