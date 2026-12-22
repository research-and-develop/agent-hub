/**
 * The motivating scenario, end to end through real MCP clients: two agents,
 * each with its own server process context and connection, one hub file.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';

import { sharedHub } from '../core/testContext';
import type { HubContext } from '../core/context';
import { startSessionRuntime } from './runtime';
import { createHubServer } from './server';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

async function connect(ctx: HubContext, clientName: string) {
  const server = createHubServer(ctx);
  const client = new Client({ name: clientName, version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const texts = (result.content as { text: string }[]).map((c) => c.text);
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
    expect(String(bad.data)).toContain('res:<kind>/<name>');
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
