import { readdir, stat } from "node:fs/promises";
import * as path from "node:path";
import { pathKey } from "./paths";

async function isWorkspaceRoot(dir: string): Promise<boolean> {
  try {
    return (await stat(path.join(dir, ".plastic"))).isDirectory();
  } catch {
    return false;
  }
}

/** Finds the workspace a folder belongs to, or workspaces directly inside it. */
export async function findRoots(folders: string[]): Promise<string[]> {
  const roots = new Map<string, string>();
  for (const folder of folders) {
    let found = false;
    for (let dir = folder; ; dir = path.dirname(dir)) {
      if (await isWorkspaceRoot(dir)) {
        roots.set(pathKey(dir), dir);
        found = true;
        break;
      }
      if (dir === path.dirname(dir)) break;
    }
    if (found) continue;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const dir = path.join(folder, entry.name);
      if (entry.isDirectory() && (await isWorkspaceRoot(dir))) {
        roots.set(pathKey(dir), dir);
      }
    }
  }
  return [...roots.values()];
}
