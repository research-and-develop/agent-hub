/**
 * SQLite storage codecs. node:sqlite hands back numbers, strings and null;
 * these turn columns into domain values on read (decode) and back on write
 * (encode), so no query hand-converts `0/1` or `JSON.parse`s a column.
 *
 * Row schemas are plain `z.object`s (they strip unknown columns, so
 * `SELECT *` is safe) and accept node:sqlite's null-prototype row objects.
 */
import { z } from 'zod';

/** INTEGER 0/1 ⇄ boolean. Anything else in the column is corruption, not false. */
export const SqliteBool = z.codec(z.union([z.literal(0), z.literal(1)]), z.boolean(), {
  decode: (v) => v === 1,
  encode: (b) => (b ? 1 : 0),
});

/** TEXT holding JSON ⇄ a value validated by `schema`. */
export function jsonText<T extends z.ZodType>(schema: T) {
  return z.codec(z.string(), schema, {
    decode: (text, ctx) => {
      try {
        return JSON.parse(text) as z.input<T>;
      } catch {
        ctx.issues.push({ code: 'custom', message: 'column does not hold valid JSON', input: text });
        return z.NEVER;
      }
    },
    encode: (value) => JSON.stringify(value),
  });
}
