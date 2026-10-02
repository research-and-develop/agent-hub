import { describe, expect, it } from 'vitest';

import { kindFromClientName } from './clientKind';

describe('kindFromClientName', () => {
  it.each<[string | undefined, string]>([
    ['claude-code', 'claude-code'],
    ['Claude Desktop', 'claude-code'],
    ['codex-mcp-client', 'codex'],
    ['opencode', 'opencode'],
    ['gemini-cli-mcp-client', 'gemini'],
    ['hermes-agent', 'hermes'],
    ['cursor', 'other'],
    [undefined, 'other'],
    ['', 'other'],
  ])('%j → %s', (name, kind) => {
    expect(kindFromClientName(name)).toBe(kind);
  });
});
