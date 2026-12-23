/** What went wrong in a parse, and the text an agent reads about it. */

export type PathKey = string | number;

export interface Issue {
  /** Where, from the root of the parsed value. Empty: the value itself. */
  path: PathKey[];
  message: string;
  /**
   * The value is not even the right shape, so later checks on it are skipped.
   * A broken rule ("too long") is not fatal: every rule reports at once.
   */
  fatal: boolean;
}

/** `to`, `targets[0]`, `hooks.Stop[1]`; a key that is no identifier is quoted. */
export function formatPath(path: readonly PathKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') out += `[${key}]`;
    else if (/[^\w$]/.test(key) || key === '') out += `[${JSON.stringify(key)}]`;
    else out += out ? `.${key}` : key;
  }
  return out;
}

/** One block per issue, the outermost first: `✖ message` and, below it, where. */
export function prettify(issues: readonly Issue[]): string {
  return [...issues]
    .sort((a, b) => a.path.length - b.path.length)
    .map((i) => (i.path.length ? `✖ ${i.message}\n  → at ${formatPath(i.path)}` : `✖ ${i.message}`))
    .join('\n');
}

export class SchemaError extends Error {
  override readonly name = 'SchemaError';
  readonly issues: readonly Issue[];

  constructor(issues: readonly Issue[]) {
    super(prettify(issues));
    this.issues = issues;
  }
}

/** Is there a fatal issue at or after `from`? */
export function isFatal(issues: readonly Issue[], from: number): boolean {
  for (let i = from; i < issues.length; i++) if (issues[i]?.fatal) return true;
  return false;
}

/** What a value is, in the words of an error message. */
export function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isNaN(value)) return 'NaN';
  return typeof value;
}

export const wrongType = (expected: string, value: unknown): Issue => ({
  path: [],
  message: `Invalid input: expected ${expected}, received ${typeName(value)}`,
  fatal: true,
});
