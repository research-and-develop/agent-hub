/**
 * The oldest Node the hub runs on (`engines` in package.json), and what each
 * entry point says on an older one. Under a version manager Node can change
 * per folder or shell, and `hub install --node node` follows it.
 *
 * Every entry imports its check first (requireNode.ts here and in src/hook).
 * That only helps while an older Node can still read the bundle, so
 * scripts/bundle.ts lowers the syntax and db/open.ts loads node:sqlite on use,
 * never with an import. Test: scripts/bundle.test.ts.
 */
export const MIN_NODE_MAJOR = 24;

export const isOldNode = (version: string): boolean => Number.parseInt(version, 10) < MIN_NODE_MAJOR;

/** One line for a person, or null when this Node is new enough. */
export function oldNodeLine(version: string, execPath: string): string | null {
  if (!isOldNode(version)) return null;
  return (
    `agent-hub needs Node ${MIN_NODE_MAJOR} or later, but this is Node ${version} (${execPath}). ` +
    `Run "hub install" with Node ${MIN_NODE_MAJOR} or later and without --node: the hub then uses that Node in every project.`
  );
}
