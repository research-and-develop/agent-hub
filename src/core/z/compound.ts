/** Schemas made of other schemas: arrays, objects, records, unions, codecs. */
import { isFatal, wrongType, type Issue, type PathKey } from './issue';
import { Schema, type AnySchema, type Direction, type Input, type JsonSchema, type Output, type RefineCtx } from './schema';

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Run the schema of one part, putting its key in front of the issues it reports. */
function runPart(schema: AnySchema, value: unknown, key: PathKey, issues: Issue[], dir: Direction): unknown {
  const from = issues.length;
  const out = schema.run(value, issues, dir);
  for (let i = from; i < issues.length; i++) issues[i]?.path.unshift(key);
  return out;
}

export class ArraySchema<S extends AnySchema> extends Schema<Output<S>[], Input<S>[]> {
  private readonly item: S;
  private readonly least: number = 0;
  private readonly most: number = Infinity;

  constructor(item: S) {
    super();
    this.item = item;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (!Array.isArray(value)) {
      issues.push(wrongType('array', value));
      return value;
    }
    // Before the items: an oversized list must not cost a parse of every item.
    if (value.length > this.most) {
      issues.push({ path: [], message: `Too big: expected array to have <=${this.most} items`, fatal: true });
      return value;
    }
    if (value.length < this.least) issues.push({ path: [], message: `Too small: expected array to have >=${this.least} items`, fatal: false });
    return Array.from(value, (item: unknown, i) => runPart(this.item, item, i, issues, dir));
  }
  protected describeJson(): JsonSchema {
    return {
      ...(this.least > 0 ? { minItems: this.least } : {}),
      ...(this.most < Infinity ? { maxItems: this.most } : {}),
      type: 'array',
      items: this.item.json(),
    };
  }

  min(items: number): this {
    return this.copy({ least: items });
  }
  max(items: number): this {
    return this.copy({ most: items });
  }
}

export type Shape = Readonly<Record<string, AnySchema>>;

type Flatten<T> = { [K in keyof T]: T[K] } & {};
/** A key is optional when its value may be undefined; `unknown` is not that. */
type MaybeMissing<T> = unknown extends T ? false : undefined extends T ? true : false;
type Fields<S extends Shape, Side extends '_output' | '_input'> = Flatten<
  { [K in keyof S as MaybeMissing<S[K][Side]> extends true ? never : K]: S[K][Side] } & {
    [K in keyof S as MaybeMissing<S[K][Side]> extends true ? K : never]?: S[K][Side];
  }
>;

/** Unknown keys are dropped, or kept as they are when `loose`. */
export class ObjectSchema<S extends Shape = Shape> extends Schema<Fields<S, '_output'>, Fields<S, '_input'>> {
  readonly shape: S;
  private readonly loose: boolean;

  constructor(shape: S, loose = false) {
    super();
    this.shape = shape;
    this.loose = loose;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (!isDict(value)) {
      issues.push(wrongType('object', value));
      return value;
    }
    const out: Dict = {};
    for (const [key, schema] of Object.entries(this.shape)) {
      // Own keys only: `{}.constructor` is not a field. SQLite rows have no prototype.
      const present = Object.hasOwn(value, key);
      const part = runPart(schema, present ? value[key] : undefined, key, issues, dir);
      if (present || part !== undefined) out[key] = part;
    }
    if (this.loose) {
      for (const key of Object.keys(value)) {
        if (key !== '__proto__' && !Object.hasOwn(this.shape, key)) out[key] = value[key];
      }
    }
    return out;
  }
  protected describeJson(): JsonSchema {
    const required = Object.keys(this.shape).filter((key) => !this.shape[key]?.acceptsMissing());
    return {
      type: 'object',
      properties: Object.fromEntries(Object.entries(this.shape).map(([key, schema]) => [key, schema.json()])),
      ...(required.length ? { required } : {}),
      ...(this.loose ? { additionalProperties: {} } : {}),
    };
  }

  /** The same object with more (or replaced) fields. */
  extend<const E extends Shape>(fields: E): ObjectSchema<Flatten<Omit<S, keyof E> & E>> {
    if (this.checks.length) throw new Error('extend() before adding rules: they were written for the smaller object');
    return new ObjectSchema({ ...this.shape, ...fields } as unknown as Flatten<Omit<S, keyof E> & E>, this.loose);
  }
}

/** An object used as a map: any key, every value the same schema. */
export class RecordSchema<S extends AnySchema> extends Schema<Record<string, Output<S>>, Record<string, Input<S>>> {
  private readonly values: S;
  constructor(values: S) {
    super();
    this.values = values;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (!isDict(value)) {
      issues.push(wrongType('record', value));
      return value;
    }
    const out: Dict = {};
    for (const key of Object.keys(value)) {
      if (key !== '__proto__') out[key] = runPart(this.values, value[key], key, issues, dir);
    }
    return out;
  }
  protected describeJson(): JsonSchema {
    return { type: 'object', additionalProperties: this.values.json() };
  }
}

/** The first option that accepts the value. */
export class UnionSchema<const T extends readonly AnySchema[]> extends Schema<Output<T[number]>, Input<T[number]>> {
  private readonly options: T;
  constructor(options: T) {
    super();
    this.options = options;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    const near: { issues: Issue[]; out: unknown }[] = [];
    for (const option of this.options) {
      const own: Issue[] = [];
      const out = option.run(value, own, dir);
      if (own.length === 0) return out;
      if (!isFatal(own, 0)) near.push({ issues: own, out });
    }
    // Exactly one option had the right shape: its broken rules are the useful answer.
    const [only] = near;
    if (only && near.length === 1) {
      issues.push(...only.issues);
      return only.out;
    }
    issues.push({ path: [], message: 'Invalid input', fatal: true });
    return value;
  }
  protected describeJson(): JsonSchema {
    const options = this.options.map((o) => o.json());
    // Plain types only ("string or number"): the short form of the same thing.
    const plain = options.every((o) => typeof o.type === 'string' && Object.keys(o).length === 1);
    return plain ? { type: options.map((o) => o.type) } : { anyOf: options };
  }
}

/** Objects told apart by one literal field, so errors come from the right one. */
export class DiscriminatedUnionSchema<const T extends readonly ObjectSchema<any>[]> extends Schema<Output<T[number]>, Input<T[number]>> {
  private readonly key: string;
  private readonly byValue: ReadonlyMap<unknown, AnySchema>;

  constructor(key: string, options: T, tagOf: (option: AnySchema | undefined) => unknown) {
    super();
    this.key = key;
    this.byValue = new Map(options.map((o) => [tagOf((o.shape as Shape)[key]), o]));
    if (this.byValue.size !== options.length) throw new Error(`two options share one "${key}"`);
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (!isDict(value)) {
      issues.push(wrongType('object', value));
      return value;
    }
    const option = Object.hasOwn(value, this.key) ? this.byValue.get(value[this.key]) : undefined;
    if (option) return option.run(value, issues, dir);
    const known = [...this.byValue.keys()].map((k) => JSON.stringify(k)).join('|');
    issues.push({ path: [this.key], message: `Invalid option: expected one of ${known}`, fatal: true });
    return value;
  }
  protected describeJson(): JsonSchema {
    return { oneOf: [...this.byValue.values()].map((o) => o.json()) };
  }
}

export interface CodecFns<A extends AnySchema, B extends AnySchema> {
  /** Wire → domain input; report a problem on `ctx` and return `z.NEVER`. */
  decode(value: Output<A>, ctx: RefineCtx): Input<B>;
  /** Domain → wire. Gets the unbranded form: the domain schema ran backwards first. */
  encode(value: Input<B>): Output<A>;
}

/** Two schemas and the way between them: `wire` is what callers send, `domain` what code uses. */
export class CodecSchema<A extends AnySchema, B extends AnySchema> extends Schema<Output<B>, Input<A>> {
  private readonly wire: A;
  private readonly domain: B;
  private readonly fns: CodecFns<A, B>;

  constructor(wire: A, domain: B, fns: CodecFns<A, B>) {
    super();
    this.wire = wire;
    this.domain = domain;
    this.fns = fns;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    const from = issues.length;
    const [first, second] = dir === 'decode' ? [this.wire, this.domain] : [this.domain, this.wire];
    const read = first.run(value, issues, dir);
    if (issues.length > from) return value;
    const ctx: RefineCtx = { addIssue: (i) => issues.push({ path: i.path ?? [], message: i.message, fatal: true }) };
    const converted = dir === 'decode' ? this.fns.decode(read as Output<A>, ctx) : this.fns.encode(read as Input<B>);
    return issues.length > from ? value : second.run(converted, issues, dir);
  }
  protected describeJson(): JsonSchema {
    return this.wire.json();
  }
}
