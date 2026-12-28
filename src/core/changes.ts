import * as path from "node:path";
import { isInside, pathKey } from "./paths";
import type { Change } from "./status";

const META = ".meta";

export class ChangeSet {
  private readonly byKey = new Map<string, Change>();
  /** Changes worth a row in the list. Folders are left out when their contents are listed. */
  readonly visible: Change[];

  constructor(readonly all: Change[]) {
    for (const change of all) {
      this.byKey.set(pathKey(change.path), change);
    }
    const withContents = new Set<string>();
    for (const change of all) {
      for (const parent of this.parents(change.path)) {
        withContents.add(pathKey(parent.path));
      }
    }
    this.visible = all.filter((c) => !c.isDirectory || c.kind === "moved" || !withContents.has(pathKey(c.path)));
  }

  get(p: string): Change | undefined {
    return this.byKey.get(pathKey(p));
  }

  /** Pending folders above a path, nearest first. */
  private parents(p: string): Change[] {
    const found: Change[] = [];
    for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) {
      const change = this.byKey.get(pathKey(dir));
      if (change) {
        found.push(change);
      }
    }
    return found;
  }

  newParents(p: string): Change[] {
    return this.parents(p).filter((c) => c.kind === "added" || c.kind === "untracked");
  }

  under(dir: string): Change[] {
    return this.all.filter((c) => isInside(dir, c.path));
  }

  /** The .meta of an asset, or the asset of a .meta, when it is pending and listed. */
  counterpart(p: string): Change | undefined {
    const other = p.toLowerCase().endsWith(META) ? p.slice(0, -META.length) : p + META;
    const change = this.get(other);
    return change && this.visible.includes(change) ? change : undefined;
  }

  /** What has to be staged along with `paths` so that Unity references stay intact. */
  withMeta(paths: string[]): string[] {
    const result = new Map<string, string>();
    const add = (p: string | undefined) => p && result.set(pathKey(p), p);
    for (const p of paths) {
      add(p);
      add(this.counterpart(p)?.path);
      for (const folder of this.newParents(p)) {
        add(this.get(folder.path + META)?.path);
      }
    }
    return [...result.values()];
  }

  /** What has to be unstaged along with `paths`, given everything that is staged now. */
  withMetaForUnstage(paths: string[], staged: string[]): string[] {
    const result = new Map<string, string>();
    for (const p of paths) {
      result.set(pathKey(p), p);
      const other = this.counterpart(p);
      if (other) {
        result.set(pathKey(other.path), other.path);
      }
    }
    for (const p of paths) {
      for (const folder of this.newParents(p)) {
        const stillUsed = staged.some((s) => isInside(folder.path, s) && !result.has(pathKey(s)));
        const meta = this.get(folder.path + META);
        if (meta && !stillUsed) {
          result.set(pathKey(meta.path), meta.path);
        }
      }
    }
    return [...result.values()];
  }
}

export interface CheckinPlan {
  /** Private items that need `cm add` first, folders before their contents. */
  add: string[];
  /** Folders whose contents aren't listed one by one, so they need `cm add -R`. */
  addRecursive: string[];
  checkin: string[];
  /**
   * `cm checkin` always includes everything below a folder. These unstaged changes would be
   * swept in because the folder they are in has to be checked in.
   */
  sweptIn: Change[];
}

export function planCheckin(changes: ChangeSet, stagedPaths: string[]): CheckinPlan {
  const staged = new Map<string, Change>();
  for (const p of stagedPaths) {
    const change = changes.get(p);
    if (change) {
      staged.set(pathKey(change.path), change);
    }
  }
  const items = new Map(staged);
  for (const change of staged.values()) {
    // A new file can't exist in the repository without its folder.
    for (const folder of changes.newParents(change.path)) {
      items.set(pathKey(folder.path), folder);
    }
  }
  // A deleted folder goes only when everything in it goes.
  for (const change of changes.all) {
    if (change.isDirectory && change.kind === "deleted" && !items.has(pathKey(change.path))) {
      const contents = changes.under(change.path).filter((c) => !c.isDirectory);
      if (contents.length > 0 && contents.every((c) => staged.has(pathKey(c.path)))) {
        items.set(pathKey(change.path), change);
      }
    }
  }

  const ordered = [...items.values()].sort((a, b) => a.path.length - b.path.length);
  const sweptIn = new Map<string, Change>();
  for (const folder of ordered.filter((c) => c.isDirectory)) {
    for (const change of changes.under(folder.path)) {
      // Private items are only included when cm is told to, and Unvee never does.
      if (change.kind !== "untracked" && !items.has(pathKey(change.path))) {
        sweptIn.set(pathKey(change.path), change);
      }
    }
  }
  const untracked = ordered.filter((c) => c.kind === "untracked");
  const isOpaque = (c: Change) => c.isDirectory && changes.under(c.path).length === 0;
  return {
    add: untracked.filter((c) => !isOpaque(c)).map((c) => c.path),
    addRecursive: untracked.filter(isOpaque).map((c) => c.path),
    checkin: ordered.map((c) => c.path),
    sweptIn: [...sweptIn.values()],
  };
}
