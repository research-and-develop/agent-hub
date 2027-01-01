import type { AgentKind } from '../schemas';

/**
 * Map an MCP client's `clientInfo.name` to a harness kind. Names observed in
 * the wild vary ("claude-code", "codex-mcp-client", "gemini-cli-mcp-client",
 * "opencode"), so match on the distinctive substring.
 */
const PATTERNS: [RegExp, AgentKind][] = [
  [/claude/i, 'claude-code'],
  [/codex/i, 'codex'],
  [/opencode/i, 'opencode'],
  [/gemini/i, 'gemini'],
  [/hermes/i, 'hermes'],
];

/** The harness whose calls name their thread, as its users call it. Only Codex and OpenCode have one (`session.threaded`). */
export const threadedHarness = (kind: AgentKind | null): string => (kind === 'opencode' ? 'OpenCode' : 'Codex');

export function kindFromClientName(name: string | undefined): AgentKind {
  if (!name) return 'other';
  return PATTERNS.find(([re]) => re.test(name))?.[1] ?? 'other';
}
