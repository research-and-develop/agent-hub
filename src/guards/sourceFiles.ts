/**
 * Shared plumbing for the guard tests. This repo has no linter — repo-wide
 * rules are tests, and every guard that scans source strips comments first
 * (else a comment documenting a banned pattern flags itself).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SRC = path.join(ROOT, 'src');

export const isTestFile = (file: string) => file.endsWith('.test.ts');

/** Repo-relative POSIX path, for readable assertion messages. */
export const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');

export function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out.sort();
}

/** Characters after which a "/" starts a regex literal, not a division. */
const REGEX_PREFIX = new Set([...'(,=:[!&|?{};+-*%<>~^']);
const REGEX_KEYWORD_BEFORE = /\b(?:return|typeof|case|in|of)\s*$/;

/** Index just past the regex literal starting at `start` (flags included). */
function regexEnd(src: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < src.length && src[i] !== '\n') {
    const c = src[i];
    if (c === '\\') i += 1;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      i += 1;
      while (/[a-z]/i.test(src[i] ?? '')) i += 1;
      return i;
    }
    i += 1;
  }
  return i;
}

/**
 * Remove // and block comments, leaving strings, templates and regex
 * literals intact (a regex like /[<>:"]/ must not open a "string").
 * A heuristic tokenizer, not a parser: "/" starts a regex when it follows an
 * operator / opening token or a keyword like `return`. Template `${…}`
 * nesting is not tracked; keep comments out of template expressions.
 */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  let prev = ''; // last significant character outside strings/comments
  while (i < src.length) {
    const c = src[i] ?? '';
    const next = src[i + 1] ?? '';
    if (quote) {
      out += c;
      if (c === '\\') {
        out += next;
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2);
      const comment = src.slice(i, close === -1 ? src.length : close + 2);
      out += comment.replace(/[^\n]/g, ' '); // keep line numbers stable
      i += comment.length;
      continue;
    }
    if (c === '/' && (prev === '' || REGEX_PREFIX.has(prev) || REGEX_KEYWORD_BEFORE.test(out))) {
      const stop = regexEnd(src, i);
      out += src.slice(i, stop);
      i = stop;
      prev = '/';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    if (!/\s/.test(c)) prev = c;
    out += c;
    i += 1;
  }
  return out;
}

export function readCode(file: string): string {
  return stripComments(readFileSync(file, 'utf8'));
}

/** Specifiers of VALUE imports/re-exports (`import type` / `export type` are skipped). */
export function valueImports(code: string): string[] {
  const specs: string[] = [];
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
    if (!m[1] && m[2]) specs.push(m[2]);
  }
  for (const m of code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) if (m[1]) specs.push(m[1]);
  return specs;
}

/** Which top-level layer a file under src/ belongs to (core, mcp, cli, adapters, guards). */
export const layerOf = (file: string) => path.relative(SRC, file).split(path.sep)[0] ?? '';
