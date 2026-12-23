/** What a question gets and gives. */
import type { Rig, RigOptions } from './rig.ts';

export interface Answer {
  findings: string[];
  /** A run to record fixtures from, with its root thread. */
  fixtures?: Rig;
  root?: string;
}

/** `open` gives an isolated Codex; the caller closes every one of them. */
export type Question = (open: (options: RigOptions) => Promise<Rig>) => Promise<Answer>;
