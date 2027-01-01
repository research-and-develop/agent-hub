/**
 * The files a patch in the `*** Begin Patch` format is about to write, read from its
 * text the way the harness that applies it does. Only what tells a header from a
 * file's content is modelled; a malformed hunk is the harness's to refuse.
 *
 * - `codex`: `codex-rs/apply-patch/src/{parser,streaming_parser}.rs`, the same in
 *   0.179.0 and 0.180.0.
 * - `opencode`: `packages/util/src/patch.ts` in 2.7.0, which takes more: it applies
 *   a patch for another environment here, allows `*** End of File` before a move and
 *   any heredoc around the patch, and trims paths.
 */
export type PatchDialect = 'codex' | 'opencode';

const BEGIN = '*** Begin Patch';
const END = '*** End Patch';
const FILE = /^\*\*\* (Add|Delete|Update) File: (.+)$/s;
const MOVE = '*** Move to: ';
const ENVIRONMENT = '*** Environment ID:';
/** Codex's own name for this machine. Any other environment has files of its own. */
const LOCAL = 'local';

const END_OF_FILE = '*** End of File';
const ANY_HEREDOC = /^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/;

/** The patch's lines. Both also take one still wrapped in its shell heredoc. */
function patchLines(patch: string, dialect: PatchDialect): string[] {
  const text = patch.trim();
  if (dialect === 'opencode') return (ANY_HEREDOC.exec(text)?.[3] ?? text).split('\n');
  const lines = text.split('\n');
  return lines.length >= 4 && /^<<(EOF|'EOF'|"EOF")\r?$/.test(lines[0] ?? '') && lines.at(-1)?.endsWith('EOF') ? lines.slice(1, -1) : lines;
}

/**
 * Every path the patch adds, updates, deletes, or moves a file to, as written, each once.
 * null: not a patch the harness would apply, or one for another environment's files.
 */
export function patchPaths(patch: string, dialect: PatchDialect = 'codex'): string[] | null {
  const openCode = dialect === 'opencode';
  const asNamed = (name: string) => (openCode ? name.trim() : name);
  const lines = patchLines(patch, dialect);
  if (lines.length < 2 || lines[0]?.trim() !== BEGIN || lines.at(-1)?.trim() !== END) return null;
  const paths = new Set<string>();
  /** What the line before belongs to; `Updated`: an Update header, which a move may follow at once. */
  let at: 'start' | 'Add' | 'Delete' | 'Updated' | 'Update' | 'end' = 'start';
  for (const line of lines.slice(1, -1)) {
    const updating = at === 'Update' || at === 'Updated';
    // In an update an indented marker is a context line; anywhere else the indent is ignored.
    const text: string = updating ? line.trimEnd() : line.trim();
    const file: RegExpExecArray | null = at === 'end' ? null : FILE.exec(text);
    if (file?.[2] !== undefined) {
      paths.add(asNamed(file[2]));
      at = file[1] === 'Update' ? 'Updated' : file[1] === 'Add' ? 'Add' : 'Delete';
    } else if (at === 'end') {
      if (text !== '') return null;
    } else if (text === END) {
      at = 'end';
    } else if (at === 'start' && text.startsWith(ENVIRONMENT)) {
      if (!openCode && text.slice(ENVIRONMENT.length).trim() !== LOCAL) return null;
    } else if (updating) {
      if (openCode && at === 'Updated' && text === END_OF_FILE) continue; // a move may still follow
      if (at === 'Updated' && text.startsWith(MOVE)) paths.add(asNamed(text.slice(MOVE.length)));
      at = 'Update';
    } else if (at !== 'Add' || !line.startsWith('+')) {
      return null;
    }
  }
  return [...paths];
}
