/**
 * The motivating scenario, end to end through real MCP clients: two agents,
 * each with its own server process context and connection, one hub file.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { getAgent } from '../core/agents/queries';
import { syncTitle } from '../core/agents/title';
import { sharedHub } from '../core/testContext';
import type { HubContext } from '../core/context';
import { SessionTitle } from '../core/schemas';
import { startSessionRuntime } from './runtime';
import { connectTestClient } from './testClient';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

async function connect(ctx: HubContext, clientName: string) {
  // An older Codex joins like any client; how a newer one does is in codexCallers.test.ts.
  const client = await connectTestClient(ctx, { name: clientName, version: '0.150.1' });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool(name, args);
    const texts = result.content.map((c) => c.text);
    return { isError: result.isError === true, data: result.isError ? texts[0] : JSON.parse(texts[0] ?? 'null'), nudge: texts[1] ?? null };
  };
  return { call };
}

describe('two agents through MCP', () => {
  it('register → claim → who_owns → ask/reply → inbox, with the unread nudge', async () => {
    const apiCtx = hub.agent();
    const fixCtx = hub.agent();
    const api = await connect(apiCtx, 'claude-code');
    const fix = await connect(fixCtx, 'codex-mcp-client');

    expect((await api.call('hub_claim', { target: 'src/a.ts', reason: 'x' })).data).toMatch(/^NOT_REGISTERED/);
    expect((await api.call('hub_register', { name: 'public-api', task: 'splitting listForApiFeed.ts' })).data).toMatchObject({ kind: 'claude-code' });
    expect((await fix.call('hub_register', { name: 'receivable-fix', task: 'fixing receivables' })).data).toMatchObject({ kind: 'codex' });

    await api.call('hub_claim', { target: 'res:db/sales_estimate_import_items', reason: 'long split_edges transaction' });
    const owners = await fix.call('hub_who_owns', { target: 'res:db/sales_estimate_import_items' });
    expect(owners.data.owners.map((o: { agent: string }) => o.agent)).toEqual(['public-api']);

    const asking = fix.call('hub_ask', { to: 'public-api', body: 'Is the split_edges lock yours? Expected to hold for minutes?', about: 'res:db/sales_estimate_import_items', block: '5s' });
    // public-api is mid-turn: its next hub call carries the nudge.
    let nudge: string | null = null;
    for (let i = 0; i < 50 && !nudge; i++) {
      await new Promise((r) => setTimeout(r, 20));
      nudge = (await api.call('hub_list_agents')).nudge;
    }
    expect(nudge).toContain('1 question waiting on you');
    const digest = (await api.call('hub_inbox')).data;
    expect(digest.messages[0]).toMatchObject({ from: 'receivable-fix', state: 'live', waitingOnYou: true, about: 'res:db/sales_estimate_import_items' });
    await api.call('hub_reply', { to: digest.messages[0].id, body: 'Yes, mine — about 3 more minutes. Route around it.' });

    const answered = await asking;
    expect(answered.data).toMatchObject({ status: 'answered', reply: { from: 'public-api', body: 'Yes, mine — about 3 more minutes. Route around it.' } });
  });

  it('validation errors reach the agent as readable INVALID_INPUT text', async () => {
    const ctx = hub.agent();
    const agent = await connect(ctx, 'claude-code');
    await agent.call('hub_register', { name: 'a', task: 't' });
    const bad = await agent.call('hub_claim', { target: 'res:db', reason: 'x' });
    expect(bad.isError).toBe(true);
    expect(String(bad.data)).toMatch(/^INVALID_INPUT: .*res:<kind>\/<name>/s);
  });

  it('default names: the server joins at the handshake; hub_register renames it', async () => {
    const ctx = hub.agent({ project: 'D:\\dev\\x', defaultNames: true });
    const agent = await connect(ctx, 'claude-code');
    expect((await agent.call('hub_claim', { target: 'res:port/5173', reason: 'dev server' })).isError).toBe(false);
    const other = await connect(hub.agent(), 'codex');
    await other.call('hub_register', { name: 'peer', task: 't' });
    expect((await other.call('hub_who_owns', { target: 'res:port/5173' })).data.owners.map((o: { agent: string }) => o.agent)).toEqual(['x-1']);
    expect((await agent.call('hub_register', { name: 'web', task: 'the web app' })).data).toMatchObject({ name: 'web', renamed: true });
  });

  it('a name the user chose: hub_register records the task, keeps the name and says why', async () => {
    const ctx = hub.agent({ project: 'D:\\dev\\x', defaultNames: true });
    const agent = await connect(ctx, 'claude-code');
    const row = ctx.session.id && getAgent(ctx.db(), ctx.session.id);
    if (!row) throw new Error('not joined');
    syncTitle(hub.agent(), row, SessionTitle.parse('My Window'), true); // its hook
    expect((await agent.call('hub_register', { name: 'web', task: 'the web app' })).data).toMatchObject({
      name: 'my-window',
      task: 'the web app',
      renamed: false,
      note: "Your name stays my-window: it is this session's name in its CLI, which the hub follows, and the user can change it there. Your task is recorded.",
    });
    expect((await agent.call('hub_register', { name: 'my-window', task: 'more' })).data).not.toHaveProperty('note');

    const fixed = await connect(hub.agent({ defaultNames: true, env: { AGENT_HUB_NAME: 'api' } }), 'claude-code');
    expect((await fixed.call('hub_register', { name: 'web', task: 't' })).data).toMatchObject({ name: 'api', note: expect.stringContaining('AGENT_HUB_NAME') as string });
    expect((await fixed.call('hub_send', { to: 'x-1', kind: 'notice', body: 'hi' })).data).toMatchObject({ to: 'my-window', delivery: expect.stringMatching(/^x-1 is called my-window now\. /) as string });
  });

  it('the runtime ends the session on exit and releases its claims', async () => {
    const ctx = hub.agent();
    const runtime = startSessionRuntime(ctx, 60_000);
    const agent = await connect(ctx, 'claude-code');
    await agent.call('hub_register', { name: 'leaver', task: 't' });
    await agent.call('hub_claim', { target: 'src/a.ts', reason: 'x' });
    runtime.stop();

    const other = await connect(hub.agent(), 'codex');
    await other.call('hub_register', { name: 'stayer', task: 't' });
    expect((await other.call('hub_who_owns', { target: 'src/a.ts' })).data.owners).toEqual([]);
    expect((await other.call('hub_list_agents')).data.agents.map((a: { name: string }) => a.name)).toEqual(['stayer']);
  });
});
