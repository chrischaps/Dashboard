import { lstatSync, readdirSync } from 'node:fs';

// Disk (#16, DESIGN.md §9): how much a worktree costs on disk. A du-style walk of apparent
// sizes. It runs inside the disk worker, never on the daemon's event loop, so it may block.

export interface WalkResult {
  bytes: number;
  files: number;
  /** The newest mtime of anything under the root, in epoch ms; null for an empty tree. */
  newestMs: number | null;
}

export interface WalkOptions {
  /** Folders to leave out, e.g. other worktrees nested inside a main checkout. Compared by `key`. */
  exclude?: readonly string[];
  /** Called every `every` entries; the worker sleeps there so the walk never hogs the disk. */
  pause?: () => void;
  every?: number;
}

/** A path as one spelling: forward slashes, no trailing slash, lower case on Windows. */
export const pathKey = (path: string): string => {
  const p = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? p.toLowerCase() : p;
};

/**
 * Adds up every file under `root`. Links (symlinks, and junctions on Windows) are counted as
 * themselves and never followed, so a link into a shared cache isn't charged to this tree.
 * Anything it can't read is skipped, not fatal: one locked file shouldn't hide the total.
 */
export function walk(root: string, options: WalkOptions = {}): WalkResult {
  const exclude = new Set((options.exclude ?? []).map(pathKey));
  const every = options.every ?? 1000;
  const result: WalkResult = { bytes: 0, files: 0, newestMs: null };
  let seen = 0;
  const note = (size: number, mtimeMs: number) => {
    result.bytes += size;
    if (result.newestMs === null || mtimeMs > result.newestMs) result.newestMs = mtimeMs;
    if (++seen % every === 0) options.pause?.();
  };

  const stack = [root.replaceAll('\\', '/').replace(/\/+$/, '')];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = `${dir}/${name}`;
      let stat;
      try {
        stat = lstatSync(path);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!exclude.has(pathKey(path))) stack.push(path);
        note(0, stat.mtimeMs);
      } else {
        result.files++;
        note(stat.size, stat.mtimeMs);
      }
    }
  }
  return result;
}
