/**
 * The datatype layer is the only source of truth for important values.
 *
 * 1. No `as <Brand>` casts anywhere. A brand means "this went through its
 *    schema"; a cast forges that claim. Mint with `Schema.parse(...)`.
 * 2. Tool inputs and CLI commands build from src/core/schemas — no ad-hoc
 *    `z.string()` / `z.number()` / `z.int()` primitives, which would accept
 *    a path, a name or a duration without its normalisation and rules.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { SRC, listTsFiles, readCode, rel } from './sourceFiles';

const schemaFiles = listTsFiles(path.join(SRC, 'core', 'schemas'));
const BRANDS = [
  ...new Set(schemaFiles.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\.brand<'(\w+)'>/g)].map((m) => m[1] ?? ''))),
].sort();

describe('brands', () => {
  it('the brand list is discovered (guards against a silently empty scan)', () => {
    expect(BRANDS).toEqual(expect.arrayContaining(['AgentName', 'RepoPath', 'MessageId', 'EpochMs', 'DurationMs']));
  });

  const castRe = new RegExp(`\\bas\\s+(${BRANDS.join('|')})\\b`);
  it.each(listTsFiles(SRC).map((f) => [rel(f), f]))('no brand casts in %s', (_rel, file) => {
    const hits = readCode(file)
      .split('\n')
      .flatMap((line, i) => (castRe.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(hits, 'mint branded values with Schema.parse(), never `as`').toEqual([]);
  });
});

describe('no ad-hoc primitive schemas at the edges', () => {
  const edgeFiles = [...listTsFiles(path.join(SRC, 'mcp', 'tools')), ...listTsFiles(path.join(SRC, 'cli', 'commands'))].filter(
    (f) => !f.endsWith('.test.ts'),
  );
  it.each(edgeFiles.map((f) => [rel(f), f]))('%s', (_rel, file) => {
    const hits = readCode(file)
      .split('\n')
      .flatMap((line, i) => (/\bz\s*\.\s*(string|number|int|bigint)\s*\(/.test(line) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(hits, 'use (or add) a datatype in src/core/schemas').toEqual([]);
  });
});
