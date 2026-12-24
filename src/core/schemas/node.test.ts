import { describe, expect, it } from 'vitest';

import { AbsolutePath } from './fsPath';
import { NodeCommand, NodeVersion } from './node';

const messages = (r: { error?: { issues: readonly { message: string }[] } }) => r.error?.issues.map((i) => i.message).join('; ');

describe('NodeCommand', () => {
  it.each([
    ['node', 'node'],
    [' node ', 'node'],
    ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Program Files\\nodejs\\node.exe'],
    ['C:/nvm4w/nodejs/node.exe', 'C:/nvm4w/nodejs/node.exe'],
    ['/opt/homebrew/bin/node', '/opt/homebrew/bin/node'],
  ])('accepts %j as %j', (input, out) => {
    expect(NodeCommand.parse(input)).toBe(out);
  });

  it.each([
    ['', 'must not be empty'],
    ['node.exe', 'looked up on PATH'],
    ['.\\node.exe', 'full path'],
    ['bin/node', 'full path'],
    ['C:node.exe', 'full path'],
    ['%APPDATA%\\fnm\\aliases\\default\\node.exe', 'full path'],
    ['C:\\a\nb', 'single line'],
    ['C:\\a\0b', 'control characters'],
  ])('rejects %j (%s)', (input, message) => {
    const r = NodeCommand.safeParse(input);
    expect(r.success).toBe(false);
    expect(messages(r)).toContain(message);
  });

  it('is its own brand', () => {
    // @ts-expect-error a path that didn't go through NodeCommand is not one
    const c: NodeCommand = AbsolutePath.parse('C:\\nodejs\\node.exe');
    expect(c).toBeTruthy();
  });
});

describe('NodeVersion', () => {
  it.each(['24.18.0', '25.0.0-nightly20260114abfad122f8'])('accepts %j', (v) => {
    expect(NodeVersion.parse(v)).toBe(v);
  });

  it.each(['', 'v24.18.0', '24', 'node'])('rejects %j', (v) => {
    expect(NodeVersion.safeParse(v).success).toBe(false);
  });
});
