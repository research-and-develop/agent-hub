/**
 * The base of every schema: parse / encode, rules, metadata, and the wrappers
 * each schema can put around itself (`optional`, `nullable`, `catch`).
 *
 * Schemas are immutable: every method returns a changed copy. A run goes one
 * of two ways: `decode` (parse: wire → domain) and `encode` (domain → wire).
 * Only codecs differ between them.
 */
import { SchemaError, isFatal, type Issue, type PathKey } from './issue';

export type Direction = 'decode' | 'encode';

/** A JSON Schema (draft-07) node. */
export type JsonSchema = { [key: string]: unknown };

/** The guidance an agent sees in a tool's JSON Schema. */
export interface Meta {
  description?: string;
}

/** How a rule or a codec reports a problem. `path` is relative to its value. */
export interface RefineCtx {
  addIssue(issue: { message: string; path?: PathKey[] }): void;
}

/** One rule or normalisation: returns the value to go on with. */
export type Check = (value: unknown, add: (issue: Partial<Issue> & { message: string }) => void) => unknown;

declare const BRAND: unique symbol;
/** Compile-time only: the value went through the schema named `B`. */
export type Brand<B extends string> = { readonly [BRAND]: { readonly [K in B]: true } };

export type SafeResult<T> =
  | { readonly success: true; readonly data: T; readonly error?: undefined }
  | { readonly success: false; readonly error: SchemaError; readonly data?: undefined };

// `any`: Out is a parameter type too, so nothing narrower accepts every schema.
export type AnySchema = Schema<any, any>;
export type Output<S extends AnySchema> = S['_output'];
export type Input<S extends AnySchema> = S['_input'];

export abstract class Schema<Out = unknown, In = unknown> {
  /** Types only; never set. */
  declare readonly _output: Out;
  declare readonly _input: In;

  protected readonly checks: readonly Check[] = [];
  protected readonly metadata: Meta | undefined = undefined;

  /** Check the shape and convert the parts; push what is wrong. Rules run after it. */
  protected abstract walk(value: unknown, issues: Issue[], dir: Direction): unknown;
  /** The wire form as JSON Schema, without this schema's own metadata. */
  protected abstract describeJson(): JsonSchema;

  /** For other schemas: run as a part of a larger value. */
  run(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (this.checks.length === 0) return this.walk(value, issues, dir);
    const from = issues.length;
    if (dir === 'decode') return this.runChecks(this.walk(value, issues, dir), issues, from);
    // Rules are about the domain form: when encoding they come before the conversion,
    // once a first walk has shown that the value has the right shape at all.
    this.walk(value, issues, dir);
    if (isFatal(issues, from)) return value;
    issues.length = from;
    const checked = this.runChecks(value, issues, from);
    return issues.length > from ? checked : this.walk(checked, issues, dir);
  }

  private runChecks(value: unknown, issues: Issue[], from: number): unknown {
    let current = value;
    for (const check of this.checks) {
      if (isFatal(issues, from)) break;
      current = check(current, (i) => issues.push({ path: i.path ?? [], message: i.message, fatal: i.fatal ?? false }));
    }
    return current;
  }

  private attempt(value: unknown, dir: Direction): SafeResult<unknown> {
    const issues: Issue[] = [];
    const data = this.run(value, issues, dir);
    return issues.length ? { success: false, error: new SchemaError(issues) } : { success: true, data };
  }

  safeParse(value: unknown): SafeResult<Out> {
    return this.attempt(value, 'decode') as SafeResult<Out>;
  }

  /** Decode, or throw a SchemaError. */
  parse(value: unknown): Out {
    const r = this.safeParse(value);
    if (!r.success) throw r.error;
    return r.data;
  }

  safeEncode(value: Out): SafeResult<In> {
    return this.attempt(value, 'encode') as SafeResult<In>;
  }

  /** The canonical wire form of a domain value, or throw a SchemaError. */
  encode(value: Out): In {
    const r = this.safeEncode(value);
    if (!r.success) throw r.error;
    return r.data;
  }

  protected copy(changes: object): this {
    return Object.assign(Object.create(Object.getPrototypeOf(this) as object) as this, this, changes);
  }

  protected withCheck(check: Check): this {
    return this.copy({ checks: [...this.checks, check] });
  }

  /** A rule: `message` when `ok` returns false. */
  refine(ok: (value: Out) => boolean, message: string): this {
    return this.withCheck((v, add) => {
      if (!ok(v as Out)) add({ message });
      return v;
    });
  }

  /** A rule that words its own issues, or points at a field. */
  superRefine(rule: (value: Out, ctx: RefineCtx) => void): this {
    return this.withCheck((v, add) => {
      rule(v as Out, { addIssue: add });
      return v;
    });
  }

  /** Normalise in place. Must be idempotent: it runs when encoding too. */
  overwrite(normalise: (value: Out) => Out): this {
    return this.withCheck((v) => normalise(v as Out));
  }

  /** Same schema, its own type: only `parse` can make a value of it. */
  brand<B extends string>(): Schema<Out & Brand<B>, In> {
    return this as unknown as Schema<Out & Brand<B>, In>;
  }

  meta(): Meta | undefined;
  meta(metadata: Meta): this;
  meta(metadata?: Meta): this | Meta | undefined {
    return metadata ? this.copy({ metadata }) : this.metadata;
  }

  describe(description: string): this {
    return this.copy({ metadata: { ...this.metadata, description } });
  }

  optional(): Schema<Out | undefined, In | undefined> {
    return new OptionalSchema<Out, In>(this);
  }

  nullable(): Schema<Out | null, In | null> {
    return new NullableSchema<Out, In>(this);
  }

  /** `fallback` instead of a failure. Decoding only. */
  catch(fallback: Out): Schema<Out, In> {
    return new CatchSchema<Out, In>(this, fallback);
  }

  /** May an object leave this key out? */
  acceptsMissing(): boolean {
    return false;
  }

  /** The wire form (what a caller sends) as JSON Schema. */
  json(): JsonSchema {
    return { ...this.describeJson(), ...this.metadata };
  }
}

class OptionalSchema<Out, In> extends Schema<Out | undefined, In | undefined> {
  private readonly inner: Schema<Out, In>;
  constructor(inner: Schema<Out, In>) {
    super();
    this.inner = inner;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    return value === undefined ? undefined : this.inner.run(value, issues, dir);
  }
  protected describeJson(): JsonSchema {
    return this.inner.json();
  }
  override acceptsMissing(): boolean {
    return true;
  }
}

class NullableSchema<Out, In> extends Schema<Out | null, In | null> {
  private readonly inner: Schema<Out, In>;
  constructor(inner: Schema<Out, In>) {
    super();
    this.inner = inner;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    return value === null ? null : this.inner.run(value, issues, dir);
  }
  protected describeJson(): JsonSchema {
    return { anyOf: [this.inner.json(), { type: 'null' }] };
  }
  override acceptsMissing(): boolean {
    return this.inner.acceptsMissing();
  }
}

class CatchSchema<Out, In> extends Schema<Out, In> {
  private readonly inner: Schema<Out, In>;
  private readonly fallback: Out;
  constructor(inner: Schema<Out, In>, fallback: Out) {
    super();
    this.inner = inner;
    this.fallback = fallback;
  }
  protected walk(value: unknown, issues: Issue[], dir: Direction): unknown {
    if (dir === 'encode') return this.inner.run(value, issues, dir);
    const own: Issue[] = [];
    const out = this.inner.run(value, own, dir);
    return own.length ? this.fallback : out;
  }
  protected describeJson(): JsonSchema {
    return this.inner.json();
  }
  override acceptsMissing(): boolean {
    return true;
  }
}
