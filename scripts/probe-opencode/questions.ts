/** What a question gets and gives. */
import type { Rig, RigOptions } from './rig.ts';

/**
 * The facts a question found. `is` states one the adapter relies on, named by its
 * row in the plan's evidence table; one that no longer holds fails the run.
 */
export class Findings {
  readonly lines: string[] = [];
  failed = 0;

  is(row: string, fact: string, holds: boolean, seen: unknown = ''): void {
    if (!holds) this.failed++;
    const detail = (typeof seen === 'string' ? seen : JSON.stringify(seen)).replace(/\s*\n\s*/g, ' ⏎ ');
    this.lines.push(`${holds ? 'ok  ' : 'NOT '} ${row}: ${fact}${detail === '' ? '' : ` (${detail})`}`);
  }
  /** Something worth seeing that nothing depends on. */
  also(text: string): void {
    this.lines.push(`     ${text}`);
  }
}

/** `open` gives an isolated OpenCode; the caller closes every one of them. */
export type Open = (options: RigOptions) => Promise<Rig>;
export type Question = (open: Open, found: Findings) => Promise<void>;
