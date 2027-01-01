import { describe, expect, it } from 'vitest';

import { patchPaths } from './patchPaths';

const patch = (...lines: string[]) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const ADD = ['*** Add File: a.ts', '+x'];

describe('the files a patch names', () => {
  it.each<[string, string, string[]]>([
    ['each kind of change', patch(...ADD, '*** Delete File: b.ts', '*** Update File: c.ts', '@@ def f():', '-1', '+2'), ['a.ts', 'b.ts', 'c.ts']],
    ['a move: both ends', patch('*** Update File: old.ts', '*** Move to: new.ts', '@@', '-1', '+2'), ['old.ts', 'new.ts']],
    ['an update without @@', patch('*** Update File: a.ts', ' ctx', '+x', '*** Add File: b.ts', '+x'), ['a.ts', 'b.ts']],
    ['the same file twice', patch('*** Update File: a.ts', '@@', '+x', '*** Update File: a.ts', '@@', '+y'), ['a.ts']],
    ['a path with spaces', patch('*** Add File: my docs/a b.md', '+x'), ['my docs/a b.md']],
    ['no file at all', patch(), []],

    ['added text that looks like a marker', patch(...ADD, '+*** Add File: x', '+*** End Patch'), ['a.ts']],
    ['changed lines that look like markers', patch('*** Update File: a.ts', '@@', '+*** Add File: x', '-*** Delete File: y', ' *** Update File: z', ' *** End Patch', '+x'), ['a.ts']],
    ['a move marker below the first change is no move', patch('*** Update File: a.ts', '@@', '+x', '*** Move to: b.ts'), ['a.ts']],
    ['an indented header outside an update still counts', patch(...ADD, '  *** Add File: b.ts  ', '+x'), ['a.ts', 'b.ts']],
    ['blank lines inside an update', patch('*** Update File: a.ts', '@@', ' x', '', '+y', '*** End of File', '', '*** Delete File: b.ts'), ['a.ts', 'b.ts']],

    ['CRLF', patch(...ADD, '*** Update File: b.ts', '*** Move to: c.ts', '@@', '+x').replaceAll('\n', '\r\n'), ['a.ts', 'b.ts', 'c.ts']],
    ['space around the patch and its markers', `\n  ${patch(...ADD)}  \n\n`, ['a.ts']],
    ['a heredoc around it', `<<'EOF'\n${patch(...ADD)}\nEOF\n`, ['a.ts']],
    ['this machine, by name', patch('*** Environment ID: local', ...ADD), ['a.ts']],
  ])('%s', (_name, text, want) => expect(patchPaths(text)).toEqual(want));

  it.each([
    ['nothing', ''],
    ['other text', 'rm -rf src'],
    ['no end', '*** Begin Patch\n*** Add File: a.ts\n+x'],
    ['no begin', '*** Add File: a.ts\n+x\n*** End Patch'],
    ['one line', '*** Begin Patch'],
    ['text before the first file', patch('hello', ...ADD)],
    ['a header without a path', patch('*** Add File: ', '+x')],
    ['an added line without its +', patch('*** Add File: a.ts', 'x')],
    ['text below a deleted file', patch('*** Delete File: a.ts', '+x')],
    ['a file after the end', patch(...ADD, '*** End Patch', '*** Add File: b.ts', '+x')],
    ['a mismatched heredoc', `<<"EOF'\n${patch(...ADD)}\nEOF`],
    ['files on another machine', patch('*** Environment ID: remote', ...ADD)],
  ])('%s → not for us', (_name, text) => expect(patchPaths(text)).toBeNull());
});

describe('OpenCode takes what Codex refuses or reads otherwise', () => {
  const UPDATE = ['@@', '-1', '+2'];
  const eof = (...between: string[]) => patch('*** Update File: a.ts', ...between, '*** Move to: b.ts', ...UPDATE);
  it.each<[string, string, string[], string[] | null]>([
    ['a patch for another machine is applied here', patch('*** Environment ID: remote', ...ADD), ['a.ts'], null],
    ['an end-of-file marker before a move', eof('*** End of File'), ['a.ts', 'b.ts'], ['a.ts']],
    ['two of them', eof('*** End of File', '*** End of File  '), ['a.ts', 'b.ts'], ['a.ts']],
    ['space around a path', patch('*** Add File:   a.ts', '+x', '*** Update File:  b.ts', '*** Move to:  c.ts', ...UPDATE), ['a.ts', 'b.ts', 'c.ts'], ['  a.ts', ' b.ts', ' c.ts']],
    ['a heredoc with any word, and its cat', `cat <<'PATCH'\n${patch(...ADD)}\nPATCH\n`, ['a.ts'], null],
    ['a heredoc of CRLF lines', `<<"X"\n${patch(...ADD)}\nX`.replaceAll('\n', '\r\n'), ['a.ts'], null],
  ])('%s', (_name, text, openCode, codex) => {
    expect(patchPaths(text, 'opencode')).toEqual(openCode);
    expect(patchPaths(text, 'codex')).toEqual(codex);
  });

  it.each([
    ['a move marker below the first change is no move', patch('*** Update File: a.ts', '@@', '+x', '*** End of File', '*** Move to: b.ts'), ['a.ts']],
    ['an indented move marker is a context line', patch('*** Update File: a.ts', '@@', ' x', ' *** Move to: b.ts'), ['a.ts']],
    ['CRLF', patch(...ADD, '*** Delete File: b.ts').replaceAll('\n', '\r\n'), ['a.ts', 'b.ts']],
    ['not a patch', 'rm -rf src', null],
  ])('the same as in Codex: %s', (_name, text, want) => {
    expect(patchPaths(text, 'opencode')).toEqual(want);
    expect(patchPaths(text)).toEqual(want);
  });
});
