import { describe, expect, it } from 'vitest';

import { stripComments, valueImports } from './sourceFiles';

describe('stripComments', () => {
  it('removes line and block comments but keeps strings and line count', () => {
    const src = "const a = '// not a comment'; // gone\n/* gone\n too */ const b = `/* kept */`;";
    const out = stripComments(src);
    expect(out).toContain("'// not a comment'");
    expect(out).toContain('`/* kept */`');
    expect(out).not.toContain('gone');
    expect(out.split('\n')).toHaveLength(3);
  });
});

describe('valueImports', () => {
  it('skips type-only imports and finds re-exports and dynamic imports', () => {
    const code = [
      "import type { A } from './a';",
      "import { b, type C } from './b';",
      "export * from './c';",
      "export type { D } from './d';",
      "import './side-effect';",
      "const m = await import('./dyn');",
    ].join('\n');
    expect(valueImports(code)).toEqual(['./b', './c', './side-effect', './dyn']);
  });
});

describe('stripComments — regex literals', () => {
  it('a quote or // inside a regex does not derail the scan', () => {
    const src = [
      'const a = /[<>:"|?*]/; // gone-1',
      'const b = x.replace(/\/\//g, "/"); // gone-2',
      'if (/^\'x/.test(s)) return /a\/b/i; // gone-3',
      'const half = total / 2; // gone-4',
    ].join('\n');
    const out = stripComments(src);
    expect(out).not.toMatch(/gone-/);
    expect(out).toContain('/[<>:"|?*]/');
    expect(out).toContain('total / 2');
  });
});
