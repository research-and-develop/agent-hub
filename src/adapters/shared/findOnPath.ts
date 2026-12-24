/** Finding a harness's CLI on PATH the way a shell would (PATHEXT on Windows). */
import { statSync } from 'node:fs';
import path from 'node:path';

export const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** First `name` on PATH (with each PATHEXT extension on Windows), or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, exists: (p: string) => boolean = isFile): string | null {
  const win = platform === 'win32';
  const pathApi = win ? path.win32 : path.posix;
  const dirs = (env.PATH ?? env.Path ?? '').split(win ? ';' : ':').filter(Boolean);
  const exts = win ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = pathApi.join(dir.replace(/^"|"$/g, ''), name + ext.toLowerCase());
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}
