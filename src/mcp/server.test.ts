/** End to end through a real MCP client over an in-memory transport. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';

import { LATEST_SCHEMA_VERSION } from '../core/db/migrate';
import { testHubContext } from '../core/testContext';
import { createHubServer, SERVER_INSTRUCTIONS } from './server';
import { TOOLS } from './tools';

async function connect() {
  const server = createHubServer(testHubContext());
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe('agent-hub MCP server', () => {
  it('advertises its instructions and every registered tool', async () => {
    const client = await connect();
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
  });

  it('hub_status answers with the migrated schema version', async () => {
    const client = await connect();
    const result = await client.callTool({ name: 'hub_status', arguments: {} });
    const [first] = result.content as { type: string; text: string }[];
    expect(JSON.parse(first?.text ?? '')).toMatchObject({ dbPath: ':memory:', schemaVersion: LATEST_SCHEMA_VERSION, liveAgents: 0 });
  });
});
