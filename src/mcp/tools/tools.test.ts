/**
 * Registry guard (this repo's every-route-wrapped): every tool file is a
 * defineTool result listed in TOOLS, names are unique snake_case, and every
 * input survives the SDK's JSON-Schema export.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { TOOL_NAME_RE, type HubTool } from '../defineTool';
import { TOOLS } from './index';

const dir = path.dirname(fileURLToPath(import.meta.url));
const toolFiles = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'index.ts' && !f.endsWith('.test.ts'));

const isHubTool = (v: unknown): v is HubTool =>
  typeof v === 'object' && v !== null && 'register' in v && 'call' in v && 'name' in v;

describe('MCP tool registry', () => {
  it.each(toolFiles)('%s exports exactly one tool, and TOOLS lists it', async (file) => {
    const mod: Record<string, unknown> = await import(pathToFileURL(path.join(dir, file)).href);
    const tools = Object.values(mod).filter(isHubTool);
    expect(tools, `${file} must export one defineTool(...) result`).toHaveLength(1);
    expect(TOOLS).toContain(tools[0]);
  });

  it('TOOLS has no entries without a file, and names are unique snake_case', () => {
    expect(TOOLS).toHaveLength(toolFiles.length);
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(TOOL_NAME_RE);
  });

  it.each(TOOLS.map((t) => [t.name, t] as const))('%s input exports to draft-7 JSON Schema', (_name, tool) => {
    const json = z.toJSONSchema(tool.input, { target: 'draft-7', io: 'input' });
    expect(json).toMatchObject({ type: 'object' });
  });
});
