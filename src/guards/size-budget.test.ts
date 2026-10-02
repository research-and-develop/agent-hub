/**
 * Size budget: small single-purpose modules. A greenfield package has no
 * legacy, so there is no whitelist — the ceiling is the rule. Over budget
 * means split (one operation per file, like the query modules), not raise.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROOT, SRC, isTestFile, listTsFiles, rel } from './sourceFiles';

const MAX_LINES = 300;
const MAX_TEST_LINES = 500;

const files = [...listTsFiles(SRC), ...listTsFiles(path.join(ROOT, 'scripts'))];

describe('size budget', () => {
  it.each(files.map((f) => [rel(f), f]))('%s', (_rel, file) => {
    const lines = readFileSync(file, 'utf8').split('\n').length;
    expect(lines).toBeLessThanOrEqual(isTestFile(file) ? MAX_TEST_LINES : MAX_LINES);
  });
});
