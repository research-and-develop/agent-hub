/** `hub status` names the sessions still running another build of the server. */
import { afterEach, describe, expect, it } from 'vitest';

import { registerAgent } from '../../core/agents/register';
import { RegisterInput, ServerBuild } from '../../core/schemas';
import { sharedHub } from '../../core/testContext';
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
