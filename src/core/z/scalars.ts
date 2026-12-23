/** Schemas of single values: strings, numbers, booleans, literals, enums. */
import { wrongType, type Issue } from './issue';
import { Schema, type JsonSchema } from './schema';

export class StringSchema extends Schema<string, string> {
  private readonly limits: JsonSchema = {};
  private readonly patterns: readonly string[] = [];

  protected walk(value: unknown, issues: Issue[]): unknown {
    if (typeof value !== 'string') issues.push(wrongType('string', value));
    return value;
  }
  protected describeJson(): JsonSchema {
    const [first, ...more] = this.patterns;
    if (first === undefined) return { type: 'string', ...this.limits };
    if (more.length === 0) return { type: 'string', ...this.limits, pattern: first };
    return { type: 'string', ...this.limits, allOf: this.patterns.map((pattern) => ({ pattern })) };
  }

  trim(): this {
    return this.overwrite((s) => s.trim());
  }
  toLowerCase(): this {
    return this.overwrite((s) => s.toLowerCase());
  }
  min(length: number, message: string): this {
    return this.copy({ limits: { ...this.limits, minLength: length } }).refine((s) => s.length >= length, message);
  }
  max(length: number, message: string): this {
    return this.copy({ limits: { ...this.limits, maxLength: length } }).refine((s) => s.length <= length, message);
  }
  /** `re` must not be global or sticky: those keep state between calls. */
  regex(re: RegExp, message: string): this {
    if (re.global || re.sticky) throw new Error(`regex ${String(re)} must not have the g or y flag`);
    return this.copy({ patterns: [...this.patterns, re.source] }).refine((s) => re.test(s), message);
  }
}

export class NumberSchema extends Schema<number, number> {
  private readonly integer: boolean;
  private readonly typeMessage: string | undefined;
  private readonly limits: JsonSchema = {};

  constructor(opts: { integer: boolean; message?: string | undefined }) {
    super();
    this.integer = opts.integer;
    this.typeMessage = opts.message;
    if (opts.integer) this.limits = { minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER };
  }

  protected walk(value: unknown, issues: Issue[]): unknown {
    const isNumber = typeof value === 'number' && Number.isFinite(value);
    if (!isNumber) {
      const issue = wrongType('number', value);
      issues.push({ ...issue, message: this.typeMessage ?? issue.message });
    } else if (this.integer && !Number.isInteger(value)) {
      const issue = wrongType('int', value);
      issues.push({ ...issue, message: this.typeMessage ?? issue.message });
    } else if (this.integer && !Number.isSafeInteger(value)) {
      issues.push({ path: [], message: this.typeMessage ?? 'Invalid input: integers must be within the safe integer range', fatal: true });
    }
    return value;
  }
  protected describeJson(): JsonSchema {
    return { type: this.integer ? 'integer' : 'number', ...this.limits };
  }

  min(least: number, message = `Too small: expected number to be >=${least}`): this {
    return this.copy({ limits: { ...this.limits, minimum: least } }).refine((n) => n >= least, message);
  }
  max(most: number, message = `Too big: expected number to be <=${most}`): this {
    return this.copy({ limits: { ...this.limits, maximum: most } }).refine((n) => n <= most, message);
  }
  nonnegative(message?: string): this {
    return this.min(0, message);
  }
  positive(message = 'Too small: expected number to be >0'): this {
    return this.copy({ limits: { ...this.limits, exclusiveMinimum: 0 } }).refine((n) => n > 0, message);
  }
}

export class BooleanSchema extends Schema<boolean, boolean> {
  protected walk(value: unknown, issues: Issue[]): unknown {
    if (typeof value !== 'boolean') issues.push(wrongType('boolean', value));
    return value;
  }
  protected describeJson(): JsonSchema {
    return { type: 'boolean' };
  }
}

/** Anything, passed through as it is. */
export class UnknownSchema extends Schema<unknown, unknown> {
  protected walk(value: unknown): unknown {
    return value;
  }
  protected describeJson(): JsonSchema {
    return {};
  }
  override acceptsMissing(): boolean {
    return true;
  }
}

export type LiteralValue = string | number | boolean;

export class LiteralSchema<const T extends LiteralValue> extends Schema<T, T> {
  readonly value: T;
  constructor(value: T) {
    super();
    this.value = value;
  }
  protected walk(value: unknown, issues: Issue[]): unknown {
    if (value !== this.value) issues.push({ path: [], message: `Invalid input: expected ${JSON.stringify(this.value)}`, fatal: true });
    return value;
  }
  protected describeJson(): JsonSchema {
    return { type: typeof this.value, const: this.value };
  }
}

export class EnumSchema<const T extends string> extends Schema<T, T> {
  /** The values, in the order they were declared. */
  readonly options: readonly T[];
  private readonly message: string | undefined;

  constructor(options: readonly T[], message?: string) {
    super();
    this.options = options;
    this.message = message;
  }
  protected walk(value: unknown, issues: Issue[]): unknown {
    if (!(this.options as readonly unknown[]).includes(value)) {
      const known = this.options.map((o) => JSON.stringify(o)).join('|');
      issues.push({ path: [], message: this.message ?? `Invalid option: expected one of ${known}`, fatal: true });
    }
    return value;
  }
  protected describeJson(): JsonSchema {
    return { type: 'string', enum: [...this.options] };
  }

  /** The same enum without some values. */
  exclude<const X extends T>(values: readonly X[]): EnumSchema<Exclude<T, X>> {
    const gone: readonly string[] = values;
    return new EnumSchema(this.options.filter((o): o is Exclude<T, X> => !gone.includes(o)), this.message);
  }
}
