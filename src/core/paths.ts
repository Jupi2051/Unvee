import * as path from "node:path";

/** Identity of a path. Windows paths are case-insensitive. */
export function pathKey(p: string): string {
  const normal = path.normalize(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? normal.toLowerCase() : normal;
}

export function isInside(parent: string, p: string): boolean {
  const parentKey = pathKey(parent);
  const key = pathKey(p);
  return key !== parentKey && key.startsWith(parentKey.endsWith(path.sep) ? parentKey : parentKey + path.sep);
}

const GENERATED = new Set([
  ".plastic", ".git", ".vs", "library", "temp", "logs", "obj", "usersettings", "build", "builds", "node_modules",
]);

/**
 * Unity rewrites folders like Library and Temp constantly. Changes there must not trigger a refresh.
 * A folder called "Library" inside Assets or Packages is real project content, so it does count.
 */
export function isGenerated(root: string, p: string): boolean {
  for (const segment of path.relative(root, p).split(/[\\/]/)) {
    const name = segment.toLowerCase();
    if (name === "assets" || name === "packages") {
      return false;
    }
    if (GENERATED.has(name)) {
      return true;
    }
  }
  return false;
}
