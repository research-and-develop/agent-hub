import { describe, expect, it } from 'vitest';

import { HubError } from '../errors';
import { AgentName, DeliveryLevel, HarnessKind, HarnessVersion, InstallScope, NameSource, PromptId, ServerBuild, SessionTitle, minDelivery, supportsDelivery } from './agent';
import { BranchName, GitSha, shortSha } from './git';
import { ClaimId, MessageId, MessageSeq, newMessageId } from './ids';
import { parseOrThrow } from './parse';
import { RepoPath } from './repoPath';
import { MessageBody, TaskSummary, messageSubject } from './text';

describe('AgentName', () => {
  it.each([
    ['public-api', 'public-api'],
    ['Public-API', 'public-api'],
    [' finance-3a ', 'finance-3a'],
    ['plan_mass_banks_payments', 'plan_mass_banks_payments'],
    ['x', 'x'],
  ])('%j → %j', (input, expected) => {
    expect(AgentName.parse(input)).toBe(expected);
  });

  it.each(['', '-x', 'x-', 'has space', 'a'.repeat(49), 'ünïcode', 'a.b'])('rejects %j', (input) => {
    expect(AgentName.safeParse(input).success).toBe(false);
  });
});

describe('SessionTitle: a session’s name in its harness', () => {
  it.each([
    ['as given, any script', 'Преглед на фактури!', 'Преглед на фактури!'],
    ['on one line, single spaces', '  Fix\tthe \r\n login\u0007bug ', 'Fix the login bug'],
    ['at most 200 characters, astral ones counted once', '😀'.repeat(201), '😀'.repeat(200)],
    ['with no space left at the cut', `${'x'.repeat(199)} yz`, 'x'.repeat(199)],
  ])('%s', (_what, input, title) => {
    expect(SessionTitle.parse(input)).toBe(title);
    expect(SessionTitle.parse(title)).toBe(title); // a stored title reads back as itself
  });

  it.each(['', ' \t ', '\u0000', null, 5])('%j is none', (input) => {
    expect(SessionTitle.safeParse(input).success).toBe(false);
  });
});

it('NameSource: who chose a hub name (agents_name_from_ck)', () => {
  expect(NameSource.options).toEqual(['agent', 'env', 'harness']);
});

describe('MessageSeq', () => {
  it.each([0, 1, 9_007_199_254_740_991])('accepts %j', (n) => {
    expect(MessageSeq.parse(n)).toBe(n);
  });
  it.each([
    [-1, 'must be 0 or more'],
    [1.5, 'must be an integer message position'],
    ['3', 'must be an integer message position'],
  ])('rejects %j (%s)', (input, message) => {
    const r = MessageSeq.safeParse(input);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain(message);
  });
});

describe('GitSha', () => {
  const sha1 = 'C69F3824'.padEnd(40, 'A');
  it('accepts full SHA-1 / SHA-256 ids, lowercased', () => {
    expect(GitSha.parse(sha1)).toBe(sha1.toLowerCase());
    expect(GitSha.safeParse('a'.repeat(64)).success).toBe(true);
  });
  it.each(['c69f3824', 'g'.repeat(40), 'a'.repeat(41)])('rejects %j (no abbreviations, hex only)', (input) => {
    expect(GitSha.safeParse(input).success).toBe(false);
  });
  it('shortSha gives the digest prefix', () => {
    expect(shortSha(GitSha.parse(sha1))).toBe('c69f3824');
  });
});

describe('BranchName (git check-ref-format --branch)', () => {
  it.each(['master', 'feat/asana-remove-webhooks', 'fix/a.b', 'release-2.1'])('accepts %j', (name) => {
    expect(BranchName.safeParse(name).success).toBe(true);
  });
  it.each(['feat..x', 'a b', '-x', 'x.lock', 'feat/.hidden', 'x/', '@', 'a@{b', 'x.', 'a~1', 'a:b', ''])('rejects %j', (name) => {
    expect(BranchName.safeParse(name).success).toBe(false);
  });
});

describe('ids', () => {
  it('lowercases and validates UUIDs', () => {
    const id = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
    expect(MessageId.parse(id)).toBe(id.toLowerCase());
    expect(MessageId.safeParse('not-a-uuid').success).toBe(false);
  });

  it('minted ids are valid and brand-distinct at the type level', () => {
    const m = newMessageId();
    expect(MessageId.safeParse(m).success).toBe(true);
    // @ts-expect-error a MessageId is not a ClaimId, though both are UUID strings
    const c: ClaimId = m;
    // @ts-expect-error a plain string is not a RepoPath — it must be parsed
    const p: RepoPath = 'src/a.ts';
    void c;
    void p;
  });
});

describe('text', () => {
  it('one-liners are trimmed, single-line and control-free', () => {
    expect(TaskSummary.parse('  splitting listForApiFeed.ts ')).toBe('splitting listForApiFeed.ts');
    expect(TaskSummary.safeParse('a\nb').error?.issues[0]?.message).toContain('single line');
    expect(TaskSummary.safeParse('bell\u0007').success).toBe(false);
    expect(TaskSummary.safeParse('x'.repeat(201)).success).toBe(false);
  });

  it('message bodies normalise CRLF and keep tabs/newlines', () => {
    expect(MessageBody.parse('line1\r\nline2\r\n\tindented\n')).toBe('line1\nline2\n\tindented');
  });

  it('the subject is the first line, cut with an ellipsis', () => {
    expect(messageSubject(MessageBody.parse('Is the split_edges lock yours?\nDetails…'))).toBe('Is the split_edges lock yours?');
    const long = messageSubject(MessageBody.parse('x'.repeat(300)));
    expect(long).toHaveLength(120);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('DeliveryLevel', () => {
  it('higher levels imply lower ones', () => {
    expect(supportsDelivery('idle-wake', 'pull')).toBe(true);
    expect(supportsDelivery('in-turn', 'turn-end')).toBe(false);
    expect(DeliveryLevel.options).toEqual(['pull', 'in-turn', 'turn-end', 'idle-wake']);
  });

  it.each([
    ['pull', 'idle-wake', 'pull'],
    ['idle-wake', 'turn-end', 'turn-end'],
    ['in-turn', 'in-turn', 'in-turn'],
  ] as const)('minDelivery(%s, %s) = %s', (a, b, expected) => {
    expect(minDelivery(a, b)).toBe(expected);
    expect(minDelivery(b, a)).toBe(expected);
  });
});

describe('HarnessKind / HarnessVersion', () => {
  it('a harness is every agent kind but other (agents_harness_ck)', () => {
    expect(HarnessKind.options).toEqual(['claude-code', 'codex', 'opencode', 'gemini', 'hermes']);
    expect(HarnessKind.safeParse('other').success).toBe(false);
  });

  it.each([
    [' 2.1.352 ', '2.1.352'],
    ['0.9.0-alpha+build.7', '0.9.0-alpha+build.7'],
  ])('accepts %j as %j', (input, out) => {
    expect(HarnessVersion.parse(input)).toBe(out);
  });

  it.each([
    ['', 'must not be empty'],
    ['1.0\n2.0', 'single line'],
    ['x'.repeat(65), 'at most 64'],
    ['1.0\u0007', 'control characters'],
  ])('rejects %j (%s)', (input, message) => {
    const r = HarnessVersion.safeParse(input);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join('; ')).toContain(message);
  });
});

describe('ServerBuild', () => {
  it('is 12 lowercase hex digits', () => {
    expect(ServerBuild.parse('0123456789ab')).toBe('0123456789ab');
  });

  it.each(['', '0123456789a', '0123456789abc', '0123456789AB', 'v0.1.0'])('rejects %j', (input) => {
    expect(ServerBuild.safeParse(input).success).toBe(false);
  });
});

describe('PromptId', () => {
  it('keeps an opaque id as given, trimmed', () => {
    expect(PromptId.parse(' ac4eef2f-235f-4854-b049-fc69c44fc14d ')).toBe('ac4eef2f-235f-4854-b049-fc69c44fc14d');
  });

  it.each([
    ['', 'must not be empty'],
    ['a\nb', 'single line'],
    ['x'.repeat(129), 'at most 128'],
  ])('rejects %j (%s)', (input, message) => {
    const r = PromptId.safeParse(input);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join('; ')).toContain(message);
  });
});

describe('parseOrThrow', () => {
  it('throws INVALID_INPUT with a readable message and flattened issues', () => {
    let caught: unknown;
    try {
      parseOrThrow(AgentName, 'Has Space', 'agent name');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HubError);
    const err = caught as HubError<{ issues: { path: string; message: string }[] }>;
    expect(err.code).toBe('INVALID_INPUT');
    expect(err.message).toContain('Invalid agent name');
    expect(err.details?.issues[0]?.path).toBe('(root)');
  });
});

describe('InstallScope', () => {
  it.each(['local', 'project', 'user'])('accepts %s', (s) => expect(InstallScope.parse(s)).toBe(s));
  it.each(['', 'global', 'Local'])('rejects %j with the choices spelled out', (s) => {
    const r = InstallScope.safeParse(s);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain('"user" (all your projects, the default)');
  });
});
