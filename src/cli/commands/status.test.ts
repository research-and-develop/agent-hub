/** `hub status` names the sessions still running another build of the server. */
import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../../core/agents/register';
import { RegisterInput, ServerBuild } from '../../core/schemas';
import { sharedHub } from '../../core/testContext';
import { HOOKS, fakeCodex, installCodex, theirs, type FakeCodex } from '../install/codex/codexKit';
import { fakeDeps, run } from '../install/installKit';
import { makeStatus } from './status';

const HERE = ServerBuild.parse('bbbbbbbbbbbb');
const hub = sharedHub();
afterEach(() => hub.cleanup());

const status = (build: ServerBuild | undefined, ...argv: string[]) => {
  const f = fakeDeps(build ? { build } : {});
  return run(makeStatus(() => f.deps), argv, hub.agent());
};
const join = (name: string, serverBuild?: ServerBuild) =>
  registerAgent(hub.agent({ project: 'D:\\dev\\shop', ...(serverBuild ? { serverBuild } : {}) }), RegisterInput.parse({ name, task: 't' }));

describe('hub status after a rebuild', () => {
  it('names each session to restart, and leaves out the current ones', async () => {
    join('current', HERE);
    join('older', ServerBuild.parse('aaaaaaaaaaaa'));
    join('unrecorded');
    const { out } = await status(HERE);
    expect(out).toContain('restart:  2 live sessions run another build of the hub server than this one (bbbbbbbbbbbb):');
    expect(out).toContain('older — shop — aaaaaaaaaaaa');
    expect(out).toContain('unrecorded — shop — started before builds were recorded');
    expect(out).not.toContain('current —');
    expect(JSON.parse((await status(HERE, '--json')).out)).toMatchObject({ installedBuild: HERE, otherBuild: [{ name: 'older' }, { name: 'unrecorded', build: null }] });
  });

  it.each([
    ['every session runs this build', HERE],
    ['this build is unknown', undefined],
  ])('says nothing when %s', async (_name, build) => {
    join('current', HERE);
    expect((await status(build)).out).not.toContain('restart:');
  });
});

describe('hub status and the Codex hooks', () => {
  const statusOf = (f: FakeCodex, ...argv: string[]) => run(makeStatus(() => f.deps), argv, hub.agent());
  const installed = async () => {
    const f = fakeCodex();
    await installCodex(f);
    return f;
  };

  it('names the ones that wait for approval, and says nothing once they are approved', async () => {
    const f = await installed();
    const { out } = await statusOf(f);
    expect(out).toContain('codex:    5 hooks wait for your approval in Codex (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop).');
    expect(JSON.parse((await statusOf(f, '--json')).out)).toMatchObject({ codexHooks: [expect.stringContaining('5 hooks wait'), expect.stringContaining('Open a new Codex window')] });
    f.approve();
    expect((await statusOf(f)).out).not.toContain('codex:');
    f.off.add('Stop:0:0');
    expect((await statusOf(f)).out).toContain('codex:    1 hook is switched off in Codex (Stop).');
    expect(f.stillOpen()).toBe(0);
  });

  it.each<[string, (f: FakeCodex) => void, string]>([
    ['codex is gone', (f) => void (f.opts.missing = true), 'there is no codex on PATH to ask'],
    ['codex hangs', (f) => void (f.opts.fail = { list: 'no answer to hooks/list in 3 s' }), "Couldn't ask Codex whether the hub's hooks are approved: no answer to hooks/list in 3 s."],
    ['codex does not start', (f) => void (f.opts.fail = { open: 'boom' }), 'approved: boom.'],
  ])('still works when %s', async (_name, change, text) => {
    const f = await installed();
    change(f);
    const r = await statusOf(f);
    expect(r.code).toBe(0);
    expect(r.out).toContain('db:');
    expect(r.out).toContain(text);
    expect(f.stillOpen()).toBe(0);
  });

  it.each<[string, string | null]>([
    ['there is no hooks.json', null],
    ["hooks.json holds only the user's", JSON.stringify({ hooks: { Stop: [theirs('mine')] } })],
    ['hooks.json is broken', '{'],
  ])('does not ask Codex when %s', async (_name, text) => {
    const f = fakeCodex({ fail: { open: 'asked anyway' } });
    if (text !== null) f.seed(HOOKS, text);
    expect((await statusOf(f)).out).not.toContain('codex:');
  });
});
