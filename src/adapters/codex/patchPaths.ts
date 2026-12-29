/**
 * The files an `apply_patch` call is about to write, read from its patch text the
 * way Codex reads it (`codex-rs/apply-patch/src/{parser,streaming_parser}.rs`, the
 * same in 0.179.0 and 0.180.0). Only what tells a header from a file's content is
 * modelled; a malformed hunk is Codex's to refuse.
 */
const BEGIN = '*** Begin Patch';
const END = '*** End Patch';
const FILE = /^\*\*\* (Add|Delete|Update) File: (.+)$/s;
const MOVE = '*** Move to: ';
const ENVIRONMENT = '*** Environment ID:';
/** Codex's own name for this machine. Any other environment has files of its own. */
const LOCAL = 'local';

/** Codex also takes a patch still wrapped in its shell heredoc. */
function unwrapped(lines: string[]): string[] {
  return lines.length >= 4 && /^<<(EOF|'EOF'|"EOF")\r?$/.test(lines[0] ?? '') && lines.at(-1)?.endsWith('EOF') ? lines.slice(1, -1) : lines;
}

/**
 * Every path the patch adds, updates, deletes, or moves a file to, as written, each once.
 * null: not a patch Codex would apply, or one for another environment's files.
 */
export function patchPaths(patch: string): string[] | null {
  const lines = unwrapped(patch.trim().split('\n'));
  if (lines.length < 2 || lines[0]?.trim() !== BEGIN || lines.at(-1)?.trim() !== END) return null;
  const paths = new Set<string>();
  /** What the line before belongs to; `Updated`: an Update header, which a move may follow at once. */
  let at: 'start' | 'Add' | 'Delete' | 'Updated' | 'Update' | 'end' = 'start';
  for (const line of lines.slice(1, -1)) {
    const updating = at === 'Update' || at === 'Updated';
    // In an update an indented marker is a context line; anywhere else Codex ignores the indent.
    const text: string = updating ? line.trimEnd() : line.trim();
    const file: RegExpExecArray | null = at === 'end' ? null : FILE.exec(text);
    if (file?.[2] !== undefined) {
      paths.add(file[2]);
      at = file[1] === 'Update' ? 'Updated' : file[1] === 'Add' ? 'Add' : 'Delete';
    } else if (at === 'end') {
      if (text !== '') return null;
    } else if (text === END) {
      at = 'end';
    } else if (at === 'start' && text.startsWith(ENVIRONMENT)) {
      if (text.slice(ENVIRONMENT.length).trim() !== LOCAL) return null;
    } else if (updating) {
      if (at === 'Updated' && text.startsWith(MOVE)) paths.add(text.slice(MOVE.length));
      at = 'Update';
    } else if (at !== 'Add' || !line.startsWith('+')) {
      return null;
    }
  }
  return [...paths];
}
