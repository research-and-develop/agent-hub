/** End to end through a real MCP client over an in-memory transport. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';

import { LATEST_SCHEMA_VERSION } from '../core/db/migrate';
import { testHubContext } from '../core/testContext';
import { AgentName } from '../core/schemas';
import { TOOL } from '../core/toolNames';
import { createHubServer, serverInstructions } from './server';
import { TOOLS } from './tools';

async function connect(ctx = testHubContext(), clientInfo = { name: 'test', version: '0' }) {
  const server = createHubServer(ctx);
  const client = new Client(clientInfo);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe('agent-hub MCP server', () => {
  it('advertises its instructions and every registered tool', async () => {
    const client = await connect();
    expect(client.getInstructions()).toBe(serverInstructions({ mode: 'off' }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
  });

  it.each([
    ['default', { mode: 'default' } as const, /You join under a default name/],
    ['named', { mode: 'named', name: AgentName.parse('api') } as const, /You join as `api` \(AGENT_HUB_NAME\)/],
    ['off', { mode: 'off' } as const, /Call hub_register first/],
  ])('instructions (%s): the join line, hub preferred but nothing forbidden, ≤ 1200 characters, tools by name', (_, auto, join) => {
    const text = serverInstructions(auto);
    expect(text).toMatch(join);
    expect(text).toContain("Prefer it to a harness's built-in agent messaging");
    expect(text).not.toMatch(/do not use|never use|instead of SendMessage|forbidden/i);
    expect([...text].length).toBeLessThanOrEqual(1200);
    const tools: string[] = Object.values(TOOL);
    for (const [name] of text.matchAll(/hub_\w+/g)) expect(tools).toContain(name);
  });

  it('a server with default names advertises the default-name join line', async () => {
    const client = await connect(testHubContext({ defaultNames: true }));
    expect(client.getInstructions()).toBe(serverInstructions({ mode: 'default' }));
  });

  it('hub_status answers with the migrated schema version', async () => {
    const client = await connect();
    const result = await client.callTool({ name: 'hub_status', arguments: {} });
    const [first] = result.content as { type: string; text: string }[];
    expect(JSON.parse(first?.text ?? '')).toMatchObject({ dbPath: ':memory:', schemaVersion: LATEST_SCHEMA_VERSION, liveAgents: 0, liveProjects: 0, retentionDays: 30 });
  });

  it('a Claude Code client: AGENT_HUB_NAME registers at the handshake, linked to the Claude process', async () => {
    const ctx = testHubContext({ ppid: 777, env: { AGENT_HUB_NAME: 'eager' } });
    await connect(ctx, { name: 'claude-code', version: '2.1.352' });
    await vi.waitFor(() => expect(ctx.session.id).not.toBeNull());
    const row = ctx.db().prepare('SELECT name, kind, harness, harness_pid, harness_version FROM agents').get();
    expect({ ...row }).toEqual({ name: 'eager', kind: 'claude-code', harness: 'claude-code', harness_pid: 777, harness_version: '2.1.352' });
  });

  it('CLAUDE_PID, when the server has it, wins over the parent pid', async () => {
    const ctx = testHubContext({ ppid: 777, env: { AGENT_HUB_NAME: 'eager', CLAUDE_PID: '888' } });
    await connect(ctx, { name: 'claude-code', version: '2.1.352' });
    await vi.waitFor(() => expect(ctx.session.harness?.pid).toBe(888));
  });

  it('an unusable hub folder: the server still starts, and a tool says what to fix', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-blocked-'));
    const blocker = path.join(dir, 'agent-hub');
    writeFileSync(blocker, 'a file where the hub folder should be');
    try {
      const ctx = testHubContext({ dbPath: path.join(blocker, 'hub.db'), ppid: 777, env: { AGENT_HUB_NAME: 'eager' } });
      const client = await connect(ctx, { name: 'claude-code', version: '2.1.352' });
      expect((await client.listTools()).tools.length).toBe(TOOLS.length);
      const result = await client.callTool({ name: 'hub_status', arguments: {} });
      const [first] = result.content as { type: string; text: string }[];
      expect(result.isError).toBe(true);
      expect(first?.text).toMatch(/^HUB_UNAVAILABLE: /);
      expect(first?.text).toContain(blocker);
      expect(first?.text).toContain('AGENT_HUB_DB');
      ctx.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('without AGENT_HUB_NAME the handshake registers nothing', async () => {
    const ctx = testHubContext({ ppid: 777 });
    await connect(ctx, { name: 'claude-code', version: '2.1.352' });
    await vi.waitFor(() => expect(ctx.session.harness).not.toBeNull());
    expect(ctx.session.id).toBeNull();
  });
});
