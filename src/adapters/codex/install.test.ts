/** Our hooks in hooks.json: exactly which, and that nobody else's hook ever moves. */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isHubError } from '../../core/errors';
import { HOOK_GROUPS, countOurs, hooksText, movedHooks, parseHooksFile, withOurHooks, withoutOurHooks, type JsonObject } from './install';
import { CodexPayload } from './payloads';

const user = (command: string) => ({ type: 'command', command });
const U = (command: string) => ({ hooks: [user(command)] });
const OURS = HOOK_GROUPS.Stop;
const ourHook = (OURS.hooks as unknown[])[0];
/** What an older agent-hub might have written. */
const older = { type: 'mcp_tool', server: 'agent-hub', tool: 'codex_hook', timeout: 5, input: { event: 'Stop' } };
const HOLE = { hooks: [] };
const stop = (...groups: unknown[]): JsonObject => ({ hooks: { Stop: groups } });
const stopOf = (doc: JsonObject) => (doc.hooks as JsonObject | undefined)?.Stop;

describe('the hooks an install writes', () => {
  it('are the frozen ones: Codex asks every user to approve a changed one again', () => {
    const frozen = readFileSync(new URL('./hooks.frozen.json', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    expect(hooksText(withOurHooks({}))).toBe(frozen);
  });

  it('name only fields the payload schema of their event reads', () => {
    const shapes = Object.fromEntries(Object.keys(HOOK_GROUPS).map((event) => [event, Object.keys(((HOOK_GROUPS[event as keyof typeof HOOK_GROUPS].hooks as JsonObject[])[0]?.input ?? {}) as JsonObject)]));
    const sample = { cwd: 'C:\\repo', session_id: '01a2b3c4-0000-7000-8000-000000000001', turn_id: 't1', tool_name: 'x', tool_input: { command: 'p' }, source: 'startup', stop_hook_active: false };
    for (const [event, fields] of Object.entries(shapes)) {
      const parsed = CodexPayload.parse({ ...sample, event });
      expect(Object.keys(parsed).sort()).toEqual([...fields].sort());
    }
  });
});

describe('positions', () => {
  it.each<[string, unknown[], unknown[], unknown[]]>([
    // before, after install, after uninstall
    ['no hooks yet', [], [OURS], []],
    ['the user has some: ours goes last', [U('a'), U('b')], [U('a'), U('b'), OURS], [U('a'), U('b')]],
    ['ours in the middle stays there', [U('a'), OURS, U('b')], [U('a'), OURS, U('b')], [U('a'), HOLE, U('b')]],
    ['ours first stays there', [OURS, U('b')], [OURS, U('b')], [HOLE, U('b')]],
    ['an older one is replaced where it is', [U('a'), { hooks: [older] }, U('b')], [U('a'), OURS, U('b')], [U('a'), HOLE, U('b')]],
    ['a hole that was left stays, ours goes last', [U('a'), HOLE, U('b')], [U('a'), HOLE, U('b'), OURS], [U('a'), HOLE, U('b')]],
    ['two of ours: one is enough', [OURS, U('a'), OURS], [OURS, U('a')], [HOLE, U('a')]],
    ['two of ours, the user between and after', [OURS, U('a'), OURS, U('b')], [OURS, U('a'), HOLE, U('b')], [HOLE, U('a'), HOLE, U('b')]],
    ['inside a group of the user', [{ hooks: [user('a'), older, user('b')] }], [{ hooks: [user('a'), ourHook, user('b')] }], [{ hooks: [user('a'), user('b')] }]],
    ['inside a group that fires at other times', [{ matcher: 'x', hooks: [user('a'), ourHook] }], [{ matcher: 'x', hooks: [user('a')] }, OURS], [{ matcher: 'x', hooks: [user('a')] }]],
  ])('%s', (_name, before, installed, removed) => {
    const after = withOurHooks(stop(...before));
    expect(stopOf(after)).toEqual(installed);
    expect(countOurs(after)).toBe(5);
    expect(withOurHooks(after)).toEqual(after);
    const gone = withoutOurHooks(stop(...before));
    expect(stopOf(gone) ?? []).toEqual(removed);
    expect(countOurs(gone)).toBe(0);
  });

  it.each<[string, unknown[], number]>([
    ['a group of its own', [OURS, U('a')], 0],
    ['behind ours in one group', [{ hooks: [ourHook, user('a'), user('b')] }], 2],
    ['before ours in one group', [{ hooks: [user('a'), ourHook] }], 0],
  ])('says when a hook of the user has to move: %s', (_name, groups, moved) => {
    const before = stop(...groups);
    expect(movedHooks(before, withOurHooks(before))).toBe(0);
    expect(movedHooks(before, withoutOurHooks(before))).toBe(moved);
  });
});

describe('the rest of the file', () => {
  it.each<[string, JsonObject, JsonObject]>([
    ['a file of ours alone ends up empty', {}, {}],
    ['other keys stay', { description: 'mine' }, { description: 'mine' }],
    ['other events stay, an empty one too', { hooks: { Stop: [], Interrupt: [U('a')] } }, { hooks: { Interrupt: [U('a')] } }],
  ])('%s', (_name, before, after) => expect(withoutOurHooks(withOurHooks(before))).toEqual(after));

  it('an uninstall without an install changes nothing', () => {
    for (const doc of [{}, { hooks: {} }, { hooks: { Stop: [] } }, { hooks: { Stop: [], Interrupt: [U('a')] } }, stop(U('a'), HOLE)]) expect(withoutOurHooks(doc)).toEqual(doc);
  });

  it("another server's hook, and a command that only looks like ours, are not ours", () => {
    const doc = stop({ hooks: [{ ...older, server: 'other' }, { ...older, tool: 'x' }, user('agent-hub codex_hook')] });
    expect(countOurs(doc)).toBe(0);
    expect(withoutOurHooks(doc)).toEqual(doc);
  });

  it.each([
    ['not JSON', '{"hooks": ', 'is not valid JSON'],
    ['not an object', '[]', 'must hold a JSON object'],
    ['hooks in another shape', '{"hooks": {"Stop": {"hooks": []}}}', 'has "hooks" in another shape than Codex uses'],
    ['a group without hooks', '{"hooks": {"Stop": [{"matcher": "x"}]}}', 'has "hooks" in another shape than Codex uses'],
  ])('refuses a file it could not edit safely: %s', (_name, text, why) => {
    try {
      parseHooksFile(text, 'C:\\h\\hooks.json');
      expect.unreachable();
    } catch (e) {
      expect(isHubError(e) && e.code).toBe('INVALID_INPUT');
      expect(String(e)).toContain(`C:\\h\\hooks.json ${why}`);
      expect(String(e)).toContain('nothing was changed');
    }
  });

  it.each([null, '', ' \n', '\uFEFF{}'])('reads %j as an empty file', (text) => expect(parseHooksFile(text, 'f')).toEqual({}));
});
