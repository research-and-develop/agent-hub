import { describe, expect, it } from 'vitest';
import { z } from '../core/z';

import { HubError } from '../core/errors';
import { ClaimTargetString } from '../core/schemas';
import { testHubContext } from '../core/testContext';
import { defineTool } from './defineTool';

const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

const echo = defineTool({
  name: 'echo_target',
  title: 'Echo',
  description: 'test',
  input: z.object({ target: ClaimTargetString }),
  run: ({ target }) => target,
});

describe('defineTool', () => {
  it('hands run() DECODED args and returns pretty JSON', async () => {
    const result = await echo.call({ target: '.\\src\\a.ts#fn' }, testHubContext());
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(text(result))).toEqual({ kind: 'symbol', path: 'src/a.ts', symbol: 'fn' });
  });

  it('invalid args → INVALID_INPUT with the schema\'s explanation', async () => {
    const result = await echo.call({ target: 'res:db' }, testHubContext());
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^INVALID_INPUT: .*res:<kind>\/<name>/s);
  });

  it('a HubError becomes "CODE: message"', async () => {
    const tool = defineTool({
      name: 'refuses',
      title: 't',
      description: 't',
      input: z.object({}),
      run: () => {
        throw new HubError('CONFLICT', 'src/a.ts is claimed by public-api');
      },
    });
    const result = await tool.call({}, testHubContext());
    expect(result).toMatchObject({ isError: true });
    expect(text(result)).toBe('CONFLICT: src/a.ts is claimed by public-api');
  });

  it('an unexpected error is logged but NEVER echoed to the client', async () => {
    const tool = defineTool({
      name: 'explodes',
      title: 't',
      description: 't',
      input: z.object({}),
      run: () => {
        throw new Error('secret connection string postgres://u:p@h');
      },
    });
    const ctx = testHubContext();
    const result = await tool.call({}, ctx);
    expect(text(result)).toMatch(/^INTERNAL:/);
    expect(text(result)).not.toContain('postgres://');
    expect(ctx.logs.join('\n')).toContain('postgres://');
  });

  it('rejects a non-snake_case name at definition time', () => {
    expect(() => defineTool({ name: 'Bad-Name', title: 't', description: 't', input: z.object({}), run: () => null })).toThrow(/snake_case/);
  });
});
