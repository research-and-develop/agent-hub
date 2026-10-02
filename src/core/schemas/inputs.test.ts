import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ClaimInput, RegisterInput, SendMessageInput } from './inputs';
import { SqliteBool, jsonText } from './sqlite';

const toolJsonSchema = (schema: z.ZodType) =>
  // Exactly what the MCP SDK does when it advertises a tool's inputSchema.
  z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as { properties: Record<string, Record<string, unknown>> };

describe('SendMessageInput', () => {
  const base = { to: 'public-api', body: 'Is the split_edges lock yours?' };

  it('decodes a question with a wait and a target', () => {
    const m = SendMessageInput.parse({ ...base, kind: 'question', wait: '15m', about: 'res:db/sales_estimate_import_items' });
    expect(m.wait).toBe(900_000);
    expect(m.about).toEqual({ kind: 'resource', resource: 'db', name: 'sales_estimate_import_items' });
  });

  it('refuses a wait on a notice, pointing at the field', () => {
    const result = SendMessageInput.safeParse({ ...base, kind: 'notice', wait: '15m' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['wait']);
    expect(result.error?.issues[0]?.message).toContain('only a question waits');
  });
});

describe('ClaimInput', () => {
  it('bounds the TTL', () => {
    expect(ClaimInput.parse({ target: 'src/a.ts', reason: 'refactor', ttl: '2h' }).ttl).toBe(7_200_000);
    expect(ClaimInput.safeParse({ target: 'src/a.ts', reason: 'refactor', ttl: '30s' }).success).toBe(false);
    expect(ClaimInput.safeParse({ target: 'src/a.ts', reason: 'refactor', ttl: '9h' }).success).toBe(false);
  });
});

describe('operation inputs are advertisable as MCP tool schemas', () => {
  it.each([
    ['RegisterInput', RegisterInput],
    ['SendMessageInput', SendMessageInput],
    ['ClaimInput', ClaimInput],
  ])('%s converts to draft-7 JSON Schema', (_name, schema) => {
    expect(() => toolJsonSchema(schema)).not.toThrow();
  });

  it('codecs advertise their WIRE form, with the guidance agents need', () => {
    const props = toolJsonSchema(SendMessageInput).properties;
    expect(props.about?.type).toBe('string');
    expect(String(props.about?.description)).toContain('res:<db|port');
    expect(String(props.wait?.description)).toContain('between 30s and 2h');
    expect(props.to?.pattern).toBeDefined();
  });
});

describe('SQLite codecs', () => {
  it('SqliteBool maps 0/1 both ways and refuses anything else', () => {
    expect(SqliteBool.parse(1)).toBe(true);
    expect(SqliteBool.encode(false)).toBe(0);
    expect(SqliteBool.safeParse(2).success).toBe(false);
  });

  it('jsonText validates the parsed JSON and re-serialises', () => {
    const Col = jsonText(z.object({ a: z.number() }));
    expect(Col.parse('{"a":1}')).toEqual({ a: 1 });
    expect(Col.safeParse('{"a":"x"}').success).toBe(false);
    expect(Col.safeParse('nope').error?.issues[0]?.message).toContain('valid JSON');
    expect(Col.encode({ a: 2 })).toBe('{"a":2}');
  });
});
