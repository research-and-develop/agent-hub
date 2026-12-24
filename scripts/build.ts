/**
 * Build dist/: bundle.ts says what goes into it.
 *
 * dist/ is live (every open agent session runs hooks from it), so everything
 * is compiled in memory first: a failed build leaves the old files in place.
 *
 * Runs under Node's built-in type stripping (`node scripts/build.ts`), so it
 * may only use erasable TS syntax and must not import project modules.
 */
import { bundle, dist } from './bundle.ts';
import { replaceFiles } from './replaceFiles.ts';

const files = await bundle().catch(() => null); // esbuild has printed the errors

if (files === null) {
  process.stderr.write('Build failed. dist/ is unchanged: the last good build stays live.\n');
  process.exitCode = 1;
} else {
  replaceFiles(dist, files);
}
