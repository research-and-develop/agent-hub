import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { findSessionByHarness } from '../../../core/agents/harness';
import { registerAgent } from '../../../core/agents/register';
import { claimTarget, releaseClaims } from '../../../core/claims/claim';
import type { HubContext } from '../../../core/context';
import { HubError } from '../../../core/errors';
import { normalizeFsPath, type GitDirFinder } from '../../../core/gitDirs';
import { projectFromDirs } from '../../../core/project';
import { BranchName, ClaimInput, HarnessVersion, Pid, RegisterInput, ReleaseInput } from '../../../core/schemas';
import { requireSession } from '../../../core/session';
import { fakeGit, sharedHub } from '../../../core/testContext';
import { ClaudePayload } from '../payloads';
import { GATE_TEXT_MAX } from '../../shared/gate';
import { editGate } from './editGate';
import type { ClaudeHookCall } from './index';

const base = mkdtempSync(path.join(os.tmpdir(), 'agent-hub-gate-'));
const repo = normalizeFsPath(path.join(base, 'repo'));
const otherWorktree = normalizeFsPath(path.join(base, 'repo-wt2'));
mkdirSync(path.join(repo, 'src', 'lib'), { recursive: true });
mkdirSync(otherWorktree);
writeFileSync(path.join(repo, 'src', 'lib', 'Auth.ts'), '');
const repoY = normalizeFsPath(path.join(base, 'repo-y'));
mkdirSync(path.join(repoY, 'src', 'lib'), { recursive: true });
writeFileSync(path.join(repoY, 'src', 'lib', 'Auth.ts'), '');
const junction = path.join(base, 'via-junction');
const win = process.platform === 'win32';
if (win) symlinkSync(repo, junction, 'junction');
afterAll(() => rmSync(base, { recursive: true, force: true }));

let hub = sharedHub();
const dead = new Set<number>();
afterEach(() => {
  hub.cleanup();
  hub = sharedHub();
  dead.clear();
});

const CLAUDE = Pid.parse(777);
const isPidAlive = (p: number) => !dead.has(p);
const git = (worktree: string) => fakeGit({ context: () => ({ worktree, branch: BranchName.parse('master'), head: null }) });
const findGitDirs = () => ({ commonDir: path.join(repo, '.git'), worktree: repo });
/** Agents register in the temp repo, the project the gate finds for its files. */
const findProject = () => projectFromDirs(findGitDirs());

/** A registered agent; `claude` links it to the Claude process the hooks run under. */
function agent(name: string, opts: { claude?: boolean; worktree?: string } = {}) {
  const ctx = hub.agent({ isPidAlive, git: git(opts.worktree ?? repo), findGitDirs, findProject });
  if (opts.claude) {
    ctx.session.clientKind = 'claude-code';
    ctx.session.harness = { kind: 'claude-code', pid: CLAUDE, version: HarnessVersion.parse('2.1.352') };
  }
  registerAgent(ctx, RegisterInput.parse({ name, task: `${name}'s task` }));
  return ctx;
}
const claim = (ctx: HubContext, target: string, extra: Record<string, unknown> = {}) =>
  claimTarget(ctx, ClaimInput.parse({ target, reason: 'refactoring auth', ...extra }));

const AUTH = path.join(repo, 'src', 'lib', 'Auth.ts');

function gate(over: { tool?: string; file?: string; cwd?: string; input?: Record<string, unknown>; gitDirs?: GitDirFinder } = {}) {
  const ctx = hub.agent({ isPidAlive, findGitDirs: over.gitDirs ?? findGitDirs });
  const payload = ClaudePayload.parse({
    hook_event_name: 'PreToolUse',
    cwd: over.cwd ?? repo,
    tool_name: over.tool ?? 'Edit',
    tool_input: over.input ?? { file_path: over.file ?? AUTH },
  });
  if (payload.hook_event_name !== 'PreToolUse') throw new Error('unreachable');
  const call: ClaudeHookCall<typeof payload> = {
    payload,
    ctx,
    noHub: null,
    env: {},
    session: findSessionByHarness(ctx, 'claude-code', CLAUDE),
    harnessPid: CLAUDE,
  };
  const out = editGate(call) as { hookSpecificOutput: Record<string, string> } | null;
  if (!out) return { decision: 'allow' as const, text: '' };
  const h = out.hookSpecificOutput;
  expect(h.hookEventName).toBe('PreToolUse');
  if (h.permissionDecision === 'deny') return { decision: 'deny' as const, text: h.permissionDecisionReason ?? '' };
  expect(h.permissionDecision).toBeUndefined(); // never "allow": that would skip Claude Code's permission prompt
  return { decision: 'note' as const, text: h.additionalContext ?? '' };
}

type Case = [name: string, arrange: () => void, act: Parameters<typeof gate>[0], want: 'deny' | 'note' | 'allow'];

const cases: Case[] = [
  ['claimed by another agent', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/lib/Auth.ts')), {}, 'deny'],
  ['claimed by self', () => claim(agent('me', { claude: true }), 'src/lib/Auth.ts'), {}, 'allow'],
  [
    'both, mine with allowOverlap',
    () => {
      claim(agent('alice'), 'src/lib/Auth.ts');
      claim(agent('me', { claude: true }), 'src/lib/Auth.ts', { allowOverlap: true });
    },
    {},
    'allow',
  ],
  ['symbol claim only', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/lib/Auth.ts#login')), {}, 'note'],
  ['dir claim', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), {}, 'deny'],
  ['other worktree', () => (agent('me', { claude: true }), claim(agent('bob', { worktree: otherWorktree }), 'src/lib/Auth.ts')), {}, 'note'],
  ['new file in new dirs under a dir claim', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { file: path.join(repo, 'src', 'x', 'y', 'new.ts') }, 'deny'],
  ['outside the repo', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { file: path.join(base, 'elsewhere.ts') }, 'allow'],
  ['unregistered, claimed', () => claim(agent('alice'), 'src/lib/Auth.ts'), {}, 'deny'],
  ['unregistered, unclaimed', () => agent('alice'), {}, 'allow'],
  ['own symbol claim only, another holds the file', () => {
    claim(agent('alice'), 'src/lib/Auth.ts');
    claim(agent('me', { claude: true }), 'src/lib/Auth.ts#login', { allowOverlap: true });
  }, {}, 'deny'],
  ['own symbol claim only, nobody else', () => claim(agent('me', { claude: true }), 'src/lib/Auth.ts#login'), {}, 'allow'],
  ['a pid-dead holder', () => {
    agent('me', { claude: true });
    const alice = agent('alice');
    claim(alice, 'src/lib/Auth.ts');
    dead.add(alice.pid);
  }, {}, 'allow'],
  ['a stale holder (heartbeat too old)', () => {
    agent('me', { claude: true });
    const alice = agent('alice');
    claim(alice, 'src/lib/Auth.ts');
    alice.db().prepare("UPDATE agents SET heartbeat_at = heartbeat_at - 600000 WHERE name = 'alice'").run();
  }, {}, 'allow'],
  ['a released claim', () => {
    agent('me', { claude: true });
    const alice = agent('alice');
    claim(alice, 'src/lib/Auth.ts');
    releaseClaims(alice, ReleaseInput.parse({ all: true }));
  }, {}, 'allow'],
  ['an expired claim', () => {
    agent('me', { claude: true });
    const alice = agent('alice');
    claim(alice, 'src/lib/Auth.ts');
    alice.db().prepare('UPDATE claims SET expires_at = created_at + 1').run();
    hub.clock.advance(1000); // past expiry, long before anyone looks stale
  }, {}, 'allow'],
  ['a resource claim never touches a file', () => (agent('me', { claude: true }), claim(agent('alice'), 'res:db/src')), {}, 'allow'],
  ['Read of a claimed file (it carries file_path too)', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { tool: 'Read' }, 'allow'],
  ['Bash (edits through it bypass the gate)', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { tool: 'Bash', input: { command: 'rm src/lib/Auth.ts' } }, 'allow'],
  ['NotebookEdit uses notebook_path', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { tool: 'NotebookEdit', input: { notebook_path: path.join(repo, 'src', 'nb.ipynb') } }, 'deny'],
  ['Write and MultiEdit are gated', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { tool: 'MultiEdit' }, 'deny'],
  ['no file in the input', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/')), { input: {} }, 'allow'],
];

if (win) {
  cases.push(
    ['case-different path (Windows)', () => (agent('me', { claude: true }), claim(agent('alice'), 'SRC/Lib/auth.ts')), {}, 'deny'],
    ['repo behind a junction (Windows)', () => (agent('me', { claude: true }), claim(agent('alice'), 'src/lib/Auth.ts')), { cwd: junction, file: path.join(junction, 'src', 'lib', 'Auth.ts') }, 'deny'],
  );
}

describe('H5 edit gate', () => {
  it.each(cases)('%s → %s', (_name, arrange, act, want) => {
    arrange();
    const { decision, text } = gate(act);
    expect(decision).toBe(want);
    expect([...text].length).toBeLessThanOrEqual(GATE_TEXT_MAX);
    if (decision === 'deny') {
      expect(text).toContain('agent `alice`');
      expect(text).toMatch(/claimed `src\/(lib\/Auth\.ts)?`|claimed `SRC\/Lib\/auth\.ts`/);
      expect(text).toContain('"refactoring auth"');
      expect(text).toMatch(/expires in \d/);
      expect(text).toContain('hub_ask');
      expect(text).toContain('hub_claim');
      expect(text).toContain('allowOverlap: true');
    }
  });

  it('AGENT_HUB_DB from outside any repo: no worktree, so nothing to gate (no throw)', () => {
    claim(agent('alice'), 'src/');
    const notARepo: GitDirFinder = () => {
      throw new HubError('NOT_A_GIT_REPO', 'none');
    };
    expect(gate({ gitDirs: notARepo }).decision).toBe('allow');
  });

  it('deny, registered: exact text', () => {
    agent('me', { claude: true });
    claim(agent('alice'), 'src/lib/Auth.ts');
    expect(gate().text).toBe(
      [
        'agent-hub: edit refused: `src/lib/Auth.ts` is claimed by another live agent in this worktree:',
        '- agent `alice` claimed `src/lib/Auth.ts` (expires in 2h): "refactoring auth"; task "alice\'s task"',
        'To go ahead: ask `alice` first (hub_ask), or, if you must change it too, claim it yourself with hub_claim (allowOverlap: true) and tell them; then retry.',
      ].join('\n'),
    );
  });

  it('a holder that gave no task: the line ends with its reason', () => {
    const ctx = hub.agent({ isPidAlive, git: git(repo), findGitDirs, findProject, defaultNames: true });
    const { name } = requireSession(ctx);
    claim(ctx, 'src/lib/Auth.ts');
    expect(gate().text?.split('\n')[1]).toBe(`- agent \`${name}\` claimed \`src/lib/Auth.ts\` (expires in 2h): "refactoring auth"`);
  });

  it('deny, unregistered: says to register first', () => {
    claim(agent('alice'), 'src/lib/Auth.ts');
    expect(gate().text).toMatch(/\nYou aren't registered: register first \(hub_register\)\. Then ask `alice` first/);
  });

  it('note: names the holder, says where, lets the edit through', () => {
    agent('me', { claude: true });
    claim(agent('bob', { worktree: otherWorktree }), 'src/lib/Auth.ts');
    claim(agent('carol'), 'src/lib/Auth.ts#login', { allowOverlap: true });
    const { text } = gate();
    expect(text).toContain("agent-hub: heads-up, other agents' claims overlap `src/lib/Auth.ts`:");
    expect(text).toContain('- agent `bob` claimed `src/lib/Auth.ts` (expires in 2h, in another worktree)');
    expect(text).toContain('- agent `carol` claimed `src/lib/Auth.ts#login` (expires in 2h)');
    expect(text).toContain('The edit goes through.');
  });

  it('worst case stays within the limit and keeps both ways forward', () => {
    agent('me', { claude: true });
    const deep = `src/${'d'.repeat(150)}/`;
    for (const n of ['a', 'b', 'c', 'd']) {
      const ctx = hub.agent({ isPidAlive, git: git(repo), findGitDirs, findProject });
      registerAgent(ctx, RegisterInput.parse({ name: `${n}${'x'.repeat(47)}`, task: 't'.repeat(200) }));
      claimTarget(ctx, ClaimInput.parse({ target: deep, reason: '<r>'.repeat(66), allowOverlap: true }));
    }
    const { decision, text } = gate({ file: path.join(repo, deep, `${'f'.repeat(150)}.ts`) });
    expect(decision).toBe('deny');
    expect([...text].length).toBeLessThanOrEqual(GATE_TEXT_MAX);
    expect(text).toContain('hub_ask');
    expect(text).toContain('allowOverlap: true');
    expect(text).toMatch(/- \+\d more/);
    expect(text).toMatch(/expires in \d/);
  });

  describe('across projects', () => {
    const dirsY = { commonDir: path.join(repoY, '.git'), worktree: repoY };
    /** The gate's finder: a folder in repo-y belongs to Y, anything else to the main repo. */
    const byFolder: GitDirFinder = (dir) => (normalizeFsPath(dir).startsWith(repoY) ? dirsY : findGitDirs());
    const inY = (name: string) => {
      const ctx = hub.agent({ isPidAlive, git: git(repoY), findGitDirs: () => dirsY, findProject: () => projectFromDirs(dirsY) });
      registerAgent(ctx, RegisterInput.parse({ name, task: `${name}'s task` }));
      return ctx;
    };
    const AUTH_Y = path.join(repoY, 'src', 'lib', 'Auth.ts');

    it("a claim in one repo doesn't block the same path in another", () => {
      agent('me', { claude: true });
      claim(agent('alice'), 'src/lib/Auth.ts');
      expect(gate({ file: AUTH_Y, cwd: repoY, gitDirs: byFolder }).decision).toBe('allow');
    });

    it("registered in one repo, editing a file in another: only that file's repo's claims count", () => {
      agent('me', { claude: true }); // registered in the main repo
      claim(agent('alice'), 'src/lib/Auth.ts'); // main repo: must not show up
      claim(inY('bob'), 'src/lib/Auth.ts');
      const { decision, text } = gate({ file: AUTH_Y, cwd: repoY, gitDirs: byFolder });
      expect(decision).toBe('deny');
      expect(text).toContain('`bob`');
      expect(text).not.toContain('alice');
    });
  });
});
