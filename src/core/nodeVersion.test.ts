import { describe, expect, it } from 'vitest';

import { engines } from '../../package.json';
import { MIN_NODE_MAJOR, oldNodeLine } from './nodeVersion';

describe('oldNodeLine', () => {
  it('asks for the Node package.json asks for', () => {
    expect(engines.node).toBe(`>=${MIN_NODE_MAJOR}`);
  });

  it.each(['24.0.0', '24.18.0', '25.0.0-nightly20260114abfad122f8', '100.0.0'])('%s is new enough', (v) => {
    expect(oldNodeLine(v, 'C:\\node.exe')).toBeNull();
  });

  it.each(['23.11.1', '22.22.0', '18.20.8', '4.9.1'])('%s: one line with the version, the file and the fix', (v) => {
    const line = oldNodeLine(v, 'C:\\nvm4w\\nodejs\\node.exe');
    expect(line).toContain(`needs Node 24 or later, but this is Node ${v} (C:\\nvm4w\\nodejs\\node.exe)`);
    expect(line).toContain('hub install');
    expect(line).not.toContain('\n');
  });
});
