import { describe, expect, it } from 'vitest';

import { decodeHookInput, parseHookInput } from './input';

const json = '{"cwd":"C:\\\\work\\\\répo","n":1}';
const utf16le = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);

describe('hook input', () => {
  it.each([
    ['UTF-8', Buffer.from(json, 'utf8')],
    ['UTF-8 with BOM', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(json, 'utf8')])],
    ['UTF-16LE with BOM', utf16le(json)],
  ])('%s decodes to the same JSON', (_name, bytes) => {
    expect(decodeHookInput(bytes)).toBe(json);
    expect(parseHookInput(bytes)).toEqual({ cwd: 'C:\\work\\répo', n: 1 });
  });

  it.each([
    ['empty', Buffer.alloc(0)],
    ['whitespace', Buffer.from(' \r\n ')],
    ['not JSON', Buffer.from('hello')],
    ['truncated JSON', Buffer.from('{"cwd": "C:')],
    ['UTF-16 without a BOM', Buffer.from(json, 'utf16le')],
  ])('%s → null (fail open)', (_name, bytes) => {
    expect(parseHookInput(bytes)).toBeNull();
  });

  it('a 5 MB payload parses', () => {
    const big = JSON.stringify({ cwd: 'C:\\r', tool_input: { content: 'x'.repeat(5 * 1024 * 1024) } });
    expect(parseHookInput(Buffer.from(big))).toMatchObject({ cwd: 'C:\\r' });
  });
});
