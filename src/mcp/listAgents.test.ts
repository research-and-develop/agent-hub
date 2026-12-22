/** P3 through a real MCP client: 30 agents in 5 projects stay one short answer. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../core/agents/register';
import { ClaimInput, RegisterInput } from '../core/schemas';
import { claimTarget } from '../core/claims/claim';
import { sharedHub } from '../core/testContext';
import { createHubServer } from './server';

let hub = sharedHub();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
});

async function call(ctx: ReturnType<typeof hub.agent>, args: Record<string, unknown>) {
  const server = createHubServer(ctx);
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const result = await client.callTool({ name: 'hub_list_agents', arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  return first?.text ?? '';
}

describe('hub_list_agents', () => {
  it('30 agents in 5 projects: other projects one line each, the whole answer within 4000 characters', async () => {
    const projects = ['api', 'web', 'infra', 'docs', 'mobile'].map((p) => `D:\\dev\\${p}`);
    let me = hub.agent({ project: projects[0] ?? null });
    for (let i = 0; i < 30; i++) {
      const ctx = hub.agent({ project: projects[i % 5] ?? null });
      registerAgent(ctx, RegisterInput.parse({ name: `agent-${i}`, task: `working on feature number ${i} of the roadmap` }));
      claimTarget(ctx, ClaimInput.parse({ target: `src/feature-${i}.ts`, reason: 'r' }));
      if (i === 0) me = ctx;
    }
    const text = await call(me, {});
    const listing = JSON.parse(text) as { agents: unknown[]; otherProjects: string[] };
    expect(listing.agents).toHaveLength(6);
    expect(listing.otherProjects).toHaveLength(24);
    for (const line of listing.otherProjects) expect(line).not.toContain('\n');
    expect([...text].length).toBeLessThanOrEqual(4000);
  });

  it('scope project leaves the other projects out', async () => {
    const me = hub.agent({ project: 'D:\\dev\\api' });
    registerAgent(me, RegisterInput.parse({ name: 'me', task: 't' }));
    registerAgent(hub.agent({ project: 'D:\\dev\\web' }), RegisterInput.parse({ name: 'other', task: 't' }));
    const listing = JSON.parse(await call(me, { scope: 'project' })) as { agents: { name: string; you?: boolean }[]; otherProjects?: unknown };
    expect(listing.agents).toEqual([expect.objectContaining({ name: 'me', you: true })]);
    expect(listing.otherProjects).toBeUndefined();
  });
});
