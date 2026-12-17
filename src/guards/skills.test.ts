/**
 * Project skills: one full copy, every harness can find it.
 *
 * Codex, Gemini CLI and OpenCode read `.agents/skills/`; Claude Code reads only
 * `.claude/skills/`, and symlinks are unreliable on Windows. So each skill
 * lives once in `.agents/skills/<name>/`, and `.claude/skills/<name>/SKILL.md`
 * is a stub with byte-identical frontmatter that points at it
 * (docs/wiki-conventions.md#skills). This guard keeps the two in step and
 * every relative link inside a skill resolving.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { rel, ROOT } from './sourceFiles';

const FULL = path.join(ROOT, '.agents', 'skills');
const STUBS = path.join(ROOT, '.claude', 'skills');

const dirs = (dir: string) =>
  existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];

const frontmatter = (text: string) => /^---\n[\s\S]*?\n---\n/.exec(text)?.[0] ?? null;

function markdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/** Relative link targets in a markdown file, without anchors; template placeholders and code spans skipped. */
function relativeLinks(text: string): string[] {
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return [...prose.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => (m[1] ?? '').split('#')[0] ?? '')
    .filter((target) => target !== '' && !/^[a-z]+:/i.test(target) && !target.includes('{{'));
}

const skills = dirs(FULL);

describe('project skills', () => {
  it('there is at least one skill (the guard is looking in the right place)', () => {
    expect(skills.length).toBeGreaterThan(0);
  });

  it('every .claude/skills entry is a stub of an .agents/skills skill (one source of truth)', () => {
    expect(dirs(STUBS).filter((name) => !skills.includes(name))).toEqual([]);
  });

  it.each(skills)('%s: full skill has frontmatter naming it', (name) => {
    const fm = frontmatter(readFileSync(path.join(FULL, name, 'SKILL.md'), 'utf8'));
    expect(fm, `.agents/skills/${name}/SKILL.md needs a --- frontmatter block`).not.toBeNull();
    expect(fm).toMatch(new RegExp(`^name: ${name}$`, 'm'));
    expect(fm).toMatch(/^description: /m);
  });

  it.each(skills)('%s: Claude Code stub exists, matches the frontmatter and points at the skill', (name) => {
    const stubFile = path.join(STUBS, name, 'SKILL.md');
    expect(existsSync(stubFile), `missing ${rel(stubFile)}: copy the frontmatter of .agents/skills/${name}/SKILL.md into a stub`).toBe(true);
    const stub = readFileSync(stubFile, 'utf8');
    const full = readFileSync(path.join(FULL, name, 'SKILL.md'), 'utf8');
    expect(frontmatter(stub), `${rel(stubFile)}: frontmatter must be byte-identical to the full skill's`).toBe(frontmatter(full));
    expect(stub).toContain(`.agents/skills/${name}/SKILL.md`);
  });

  it.each(skills)('%s: every relative link resolves', (name) => {
    const broken = markdownFiles(path.join(FULL, name)).flatMap((file) =>
      relativeLinks(readFileSync(file, 'utf8'))
        .filter((target) => !existsSync(path.resolve(path.dirname(file), target)))
        .map((target) => `${rel(file)} → ${target}`),
    );
    expect(broken).toEqual([]);
  });
});
