/** The Codex adapter's table of levels, its payload schemas on recorded calls, and its answers' exact fields. */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { HarnessVersion } from '../../core/schemas';
import { codexCapability } from './capabilities';
import { isHubTool } from './mcpServer';
import { CodexPayload } from './payloads';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const hookCalls = readdirSync(FIXTURES).flatMap((version) =>
  readdirSync(path.join(FIXTURES, version))
    .filter((f) => !f.endsWith('.expected.json') && f !== 'initialize.json' && !f.includes('model-call'))
    .map((f) => [version, f] as const),
);

describe('levels', () => {
  it.each([
    ['0.179.0', 'idle-wake'],
    ['0.180.0', 'idle-wake'],
    ['1.0.0-alpha.2', 'idle-wake'],
    ['0.178.9', 'pull'],
    ['dev', 'pull'],
    [null, 'pull'],
  ])('%s → %s', (version, level) => {
    expect(codexCapability(version === null ? null : HarnessVersion.parse(version))).toBe(level);
  });
});

describe('payloads', () => {
  it.each(hookCalls)('%s %s: every field Codex sent is read', (version, file) => {
    const { arguments: args } = JSON.parse(readFileSync(path.join(FIXTURES, version, file), 'utf8')) as { arguments: Record<string, unknown> };
    expect(CodexPayload.parse(args)).toEqual(args);
  });
});

describe('our own tools, as a hook names them', () => {
  it.each([
    ['mcp__agent_hub__hub_inbox', true],
    ['mcp__agent_hub_2__x', false],
    ['mcp__agent-hub__hub_inbox', false],
    ['apply_patch', false],
  ])('%s: %s', (name, ours) => expect(isHubTool(name)).toBe(ours));
});
