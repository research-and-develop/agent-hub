import { describe, expect, it } from 'vitest';

import { z } from './index';

const issuesOf = (schema: z.AnySchema, value: unknown) =>
  schema.safeParse(value).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];

describe('scalars', () => {
  it.each<[string, z.AnySchema, unknown, string[]]>([
    ['string', z.string(), 3, [': Invalid input: expected string, received number']],
    ['string', z.string(), null, [': Invalid input: expected string, received null']],
    ['number', z.number(), Number.NaN, [': Invalid input: expected number, received NaN']],
    ['number', z.number(), Infinity, [': Invalid input: expected number, received number']],
    ['int', z.int(), 1.5, [': Invalid input: expected int, received number']],
    ['int with its own message', z.int('an int, please'), '3', [': an int, please']],
    ['int beyond the safe range', z.int(), 2 ** 53, [': Invalid input: integers must be within the safe integer range']],
    ['positive', z.int().positive(), 0, [': Too small: expected number to be >0']],
    ['boolean', z.boolean(), 'true', [': Invalid input: expected boolean, received string']],
    ['literal', z.literal('a'), 'b', [': Invalid input: expected "a"']],
    ['enum', z.enum(['a', 'b']), 'c', [': Invalid option: expected one of "a"|"b"']],
    ['enum: an inherited name is no option', z.enum(['a']), 'constructor', [': Invalid option: expected one of "a"']],
  ])('%s rejects %j', (_name, schema, value, expected) => {
    expect(issuesOf(schema, value)).toEqual(expected);
  });

  it('a regex with state between calls is refused', () => {
    expect(() => z.string().regex(/a/g, 'x')).toThrow(/g or y flag/);
  });
});

describe('rules', () => {
  it('run in order, normalisation included, and all of them report', () => {
    const s = z.string().trim().min(3, 'short').regex(/^\d+$/, 'digits');
    expect(s.parse(' 123 ')).toBe('123');
    expect(issuesOf(s, ' a ')).toEqual([': short', ': digits']);
  });

  it('are skipped when the shape is wrong', () => {
    let ran = false;
    const s = z.object({ a: z.string() }).superRefine(() => void (ran = true));
    expect(s.safeParse({ a: 1 }).success).toBe(false);
    expect(ran).toBe(false);
  });

  it('a schema is never changed by building on it', () => {
    const base = z.string();
    base.min(5, 'short').describe('long one');
    expect(base.parse('a')).toBe('a');
    expect(base.meta()).toBeUndefined();
  });
});

describe('objects', () => {
  const S = z.object({ a: z.string(), b: z.int().optional() });

  it('drop unknown keys, keep an absent optional key absent, and accept null-prototype rows', () => {
    const row = Object.assign(Object.create(null) as object, { a: 'x', extra: 1 });
    expect(S.parse(row)).toEqual({ a: 'x' });
    expect(Object.keys(S.parse({ a: 'x' }))).toEqual(['a']);
  });

  it('read own keys only', () => {
    expect(issuesOf(z.object({ toString: z.unknown(), a: z.string() }), Object.create({ a: 'inherited' }))).toEqual([
      'a: Invalid input: expected string, received undefined',
    ]);
  });

  it.each([null, [], 'x', undefined])('refuse %j', (v) => expect(S.safeParse(v).success).toBe(false));

  it('loose objects keep the rest; "__proto__" never becomes a prototype', () => {
    const raw: unknown = JSON.parse('{"a":"x","more":[1],"__proto__":{"admin":true}}');
    const out = z.looseObject({ a: z.string() }).parse(raw);
    expect(out).toEqual({ a: 'x', more: [1] });
    expect((out as { admin?: boolean }).admin).toBeUndefined();
    expect((z.record(z.unknown()).parse(raw) as { admin?: boolean }).admin).toBeUndefined();
  });

  it('catch() replaces a bad value, and a missing one, with the fallback', () => {
    const C = z.object({ id: z.string().optional().catch(undefined) });
    expect(C.parse({ id: 5 })).toEqual({ id: undefined });
    expect(C.parse({})).toEqual({});
  });

  it('extend() adds and replaces fields, and refuses an object that has rules', () => {
    expect(S.extend({ b: z.string() }).parse({ a: 'x', b: 'y' })).toEqual({ a: 'x', b: 'y' });
    expect(() => S.superRefine(() => {}).extend({ c: z.string() })).toThrow(/before adding rules/);
  });
});

describe('arrays', () => {
  it('an oversized list is refused before any item is parsed', () => {
    let parsed = 0;
    const item = z.string().overwrite((s) => (parsed++, s));
    expect(issuesOf(z.array(item).max(2), Array(1000).fill('x'))).toEqual([': Too big: expected array to have <=2 items']);
    expect(parsed).toBe(0);
  });
  it('issues carry the index', () => {
    expect(issuesOf(z.array(z.string()).min(1), ['a', 1])).toEqual(['1: Invalid input: expected string, received number']);
    expect(issuesOf(z.array(z.string()).min(1), [])).toEqual([': Too small: expected array to have >=1 items']);
  });
});

describe('unions', () => {
  it('report the rules of the one option that had the right shape', () => {
    const U = z.union([z.string().min(3, 'short'), z.int()]);
    expect(issuesOf(U, 'a')).toEqual([': short']);
    expect(issuesOf(U, true)).toEqual([': Invalid input']);
  });
  it('a discriminated union reports from the option its tag names', () => {
    const D = z.discriminatedUnion('k', [z.object({ k: z.literal('a'), v: z.string() }), z.object({ k: z.literal('b'), v: z.int() })]);
    expect(D.parse({ k: 'b', v: 1 })).toEqual({ k: 'b', v: 1 });
    expect(issuesOf(D, { k: 'a', v: 1 })).toEqual(['v: Invalid input: expected string, received number']);
    expect(issuesOf(D, { k: 'c' })).toEqual(['k: Invalid option: expected one of "a"|"b"']);
    expect(() => z.discriminatedUnion('k', [z.object({ k: z.string() })])).toThrow(/z.literal/);
  });
});

describe('codecs', () => {
  const Csv = z.codec(z.string(), z.array(z.string().trim()).min(1), { decode: (s) => (s ? s.split(',') : []), encode: (a) => a.join(',') });

  it('convert both ways, applying the domain rules each time', () => {
    expect(Csv.parse('a, b')).toEqual(['a', 'b']);
    expect(Csv.encode([' a ', 'b'])).toBe('a,b');
    expect(Csv.safeParse('').success).toBe(false);
    expect(Csv.safeEncode([]).success).toBe(false);
  });
  it('encode refuses a value of the wrong shape instead of converting it', () => {
    const wrong = 5 as unknown as string[];
    expect(() => Csv.encode(wrong)).toThrow(/expected array/);
  });
  it('work inside objects and wrappers', () => {
    const O = z.object({ tags: Csv.nullable(), more: Csv.optional() });
    expect(O.parse({ tags: 'a', more: 'b' })).toEqual({ tags: ['a'], more: ['b'] });
    expect(O.encode({ tags: null, more: ['x', 'y'] })).toEqual({ tags: null, more: 'x,y' });
  });
});

describe('error text', () => {
  it('lists the outermost issue first and says where each one is', () => {
    const S = z.object({ list: z.array(z.object({ 'odd key': z.string() })), a: z.string() });
    const error = S.safeParse({ list: [{}], a: 1 }).error;
    expect(error?.message).toBe(
      '✖ Invalid input: expected string, received number\n  → at a\n✖ Invalid input: expected string, received undefined\n  → at list[0]["odd key"]',
    );
    expect(() => S.parse(null)).toThrow(z.SchemaError);
  });
});

describe('toJsonSchema', () => {
  it('describes what a caller sends', () => {
    const S = z.object({
      name: z.string().min(1, 'x').max(9, 'x').regex(/^a/, 'x').describe('a name'),
      kind: z.enum(['a', 'b']).optional(),
      size: z.codec(z.union([z.string(), z.number()]), z.int(), { decode: Number, encode: String }).describe('how big'),
      ids: z.array(z.string()).min(1).max(3).optional().describe('some ids'),
      on: z.boolean().nullable(),
    });
    expect(z.toJsonSchema(S)).toEqual({
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 9, pattern: '^a', description: 'a name' },
        kind: { type: 'string', enum: ['a', 'b'] },
        size: { type: ['string', 'number'], description: 'how big' },
        ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3, description: 'some ids' },
        on: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
      },
      required: ['name', 'size', 'on'],
    });
  });
});

describe('types', () => {
  it('optional keys, brands and codec sides are inferred', () => {
    const S = z.object({ a: z.string().brand<'A'>(), b: z.int().optional(), c: z.string().nullable() });
    type Out = z.output<typeof S>;
    const ok = (v: Out): string => v.a;
    expect(ok(S.parse({ a: 'x', c: null }))).toBe('x');
    // @ts-expect-error a plain string is not the branded "A"
    const plain: Out = { a: 'x', c: null };
    // @ts-expect-error c may be null, but not missing
    const missing: z.input<typeof S> = { a: 'x' };
    void plain;
    void missing;
  });
});
