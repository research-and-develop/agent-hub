/**
 * The hub's own schema library: the few kinds of schema the datatypes need,
 * and nothing else (docs/datatypes.md). Used as `z.string()`, `z.object()`…
 */
import { ArraySchema, CodecSchema, DiscriminatedUnionSchema, ObjectSchema, RecordSchema, UnionSchema, type CodecFns, type Shape } from './compound';
import { BooleanSchema, EnumSchema, LiteralSchema, NumberSchema, StringSchema, UnknownSchema, type LiteralValue } from './scalars';
import type { AnySchema, JsonSchema } from './schema';

export { SchemaError, type Issue } from './issue';
export type { AnySchema, Input as input, JsonSchema, Output as output, RefineCtx, SafeResult, Schema } from './schema';
export type { ObjectSchema } from './compound';

/** What a codec's `decode` returns after reporting an issue: the value is not used. */
export const NEVER = undefined as never;

export const string = () => new StringSchema();
/** Any finite number. */
export const number = () => new NumberSchema({ integer: false });
/** A safe integer; `message` replaces the default for a wrong type or a fraction. */
export const int = (message?: string) => new NumberSchema({ integer: true, message });
export const boolean = () => new BooleanSchema();
export const unknown = () => new UnknownSchema();
export const literal = <const T extends LiteralValue>(value: T) => new LiteralSchema(value);

const enumOf = <const T extends string>(options: readonly T[], message?: string) => new EnumSchema(options, message);
export { enumOf as enum };

export const array = <S extends AnySchema>(item: S) => new ArraySchema(item);
/** Declared fields only: others are dropped, so `SELECT *` and extra payload fields are safe. */
export const object = <const S extends Shape>(shape: S) => new ObjectSchema(shape);
/** Declared fields are checked, others are kept as they are. */
export const looseObject = <const S extends Shape>(shape: S) => new ObjectSchema(shape, true);
export const record = <S extends AnySchema>(values: S) => new RecordSchema(values);
export const union = <const T extends readonly AnySchema[]>(options: T) => new UnionSchema(options);

export const discriminatedUnion = <const T extends readonly ObjectSchema<any>[]>(key: string, options: T) =>
  new DiscriminatedUnionSchema(key, options, (field) => {
    if (field instanceof LiteralSchema) return (field as LiteralSchema<LiteralValue>).value;
    throw new Error(`every option needs a z.literal() "${key}"`);
  });

export const codec = <A extends AnySchema, B extends AnySchema>(wire: A, domain: B, fns: CodecFns<A, B>) => new CodecSchema(wire, domain, fns);

/** The wire form of `schema` as a draft-07 document: what an MCP client is shown. */
export const toJsonSchema = (schema: AnySchema): JsonSchema => ({ $schema: 'http://json-schema.org/draft-07/schema#', ...schema.json() });
