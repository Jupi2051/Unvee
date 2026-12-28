import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { ChangeSet, planCheckin } from "../src/core/changes";
import { isGenerated, isInside } from "../src/core/paths";
import type { Change, ChangeKind } from "../src/core/status";

const ROOT = path.resolve("/g");
const at = (p: string) => path.join(ROOT, p);
const file = (p: string, kind: ChangeKind): Change => ({ path: at(p), kind, codes: [], isDirectory: false });
const dir = (p: string, kind: ChangeKind): Change => ({ ...file(p, kind), isDirectory: true });
const rel = (paths: string[]) => paths.map((p) => path.relative(ROOT, p).split(path.sep).join("/"));

const newFolder = () => new ChangeSet([
  dir("Assets/UI", "untracked"), file("Assets/UI.meta", "untracked"),
  file("Assets/UI/Menu.cs", "untracked"), file("Assets/UI/Menu.cs.meta", "untracked"),
  file("Assets/UI/Hud.cs", "untracked"), file("Assets/UI/Hud.cs.meta", "untracked"),
]);

describe("the list", () => {
  it("hides folders whose contents are listed, and keeps empty ones", () => {
    const set = new ChangeSet([...newFolder().all, dir("Assets/Empty", "untracked")]);
    expect(rel(set.visible.map((c) => c.path))).not.toContain("Assets/UI");
    expect(rel(set.visible.map((c) => c.path))).toContain("Assets/Empty");
  });
});

describe(".meta pairing", () => {
  it("works from the asset and from the .meta", () => {
    const set = new ChangeSet([file("a.cs", "modified"), file("a.cs.meta", "modified")]);
    expect(rel(set.withMeta([at("a.cs")]))).toEqual(["a.cs", "a.cs.meta"]);
    expect(rel(set.withMeta([at("a.cs.meta")]))).toEqual(["a.cs.meta", "a.cs"]);
  });

  it("adds nothing when the .meta didn't change", () => {
    expect(rel(new ChangeSet([file("a.cs", "modified")]).withMeta([at("a.cs")]))).toEqual(["a.cs"]);
  });

  it("brings the .meta of a new folder", () => {
    expect(rel(newFolder().withMeta([at("Assets/UI/Menu.cs")]))).toEqual(["Assets/UI/Menu.cs", "Assets/UI/Menu.cs.meta", "Assets/UI.meta"]);
  });

  it("releases the folder's .meta only with the last staged file in it", () => {
    const set = newFolder();
    const staged = set.withMeta([at("Assets/UI/Menu.cs"), at("Assets/UI/Hud.cs")]);
    expect(rel(set.withMetaForUnstage([at("Assets/UI/Menu.cs")], staged))).toEqual(["Assets/UI/Menu.cs", "Assets/UI/Menu.cs.meta"]);
    const left = staged.filter((p) => !p.includes("Menu"));
    expect(rel(set.withMetaForUnstage([at("Assets/UI/Hud.cs")], left))).toContain("Assets/UI.meta");
  });
});

describe("planCheckin", () => {
  it("adds new files and their new folders, folders first, and nothing else", () => {
    const plan = planCheckin(newFolder(), [at("Assets/UI/Menu.cs")]);
    expect(rel(plan.add)).toEqual(["Assets/UI", "Assets/UI/Menu.cs"]);
    expect(rel(plan.checkin)).toEqual(["Assets/UI", "Assets/UI/Menu.cs"]);
    expect(plan.sweptIn).toEqual([]);
  });

  it("warns about tracked changes that would be swept in with a folder", () => {
    const set = new ChangeSet([dir("N", "added"), file("N/a.cs", "added"), file("N/b.cs", "added"), file("N/c.cs", "untracked")]);
    expect(rel(planCheckin(set, [at("N/a.cs")]).sweptIn.map((c) => c.path))).toEqual(["N/b.cs"]);
  });

  it("adds folders recursively when cm doesn't list what is in them", () => {
    const plan = planCheckin(new ChangeSet([dir("N", "untracked")]), [at("N")]);
    expect(rel(plan.addRecursive)).toEqual(["N"]);
    expect(plan.add).toEqual([]);
  });

  it("deletes a folder only when everything in it is staged", () => {
    const set = new ChangeSet([dir("D", "deleted"), file("D/a.cs", "deleted"), file("D/b.cs", "deleted")]);
    expect(rel(planCheckin(set, [at("D/a.cs")]).checkin)).toEqual(["D/a.cs"]);
    expect(rel(planCheckin(set, [at("D/a.cs"), at("D/b.cs")]).checkin)).toEqual(["D", "D/a.cs", "D/b.cs"]);
  });

  it("ignores staged paths that are no longer pending", () => {
    expect(planCheckin(new ChangeSet([]), [at("gone.cs")]).checkin).toEqual([]);
  });
});

describe("paths", () => {
  it("knows generated Unity folders from project folders with the same name", () => {
    expect(isGenerated(ROOT, at("Library/x"))).toBe(true);
    expect(isGenerated(ROOT, at("Game/Temp/x"))).toBe(true);
    expect(isGenerated(ROOT, at("Assets/Library/x"))).toBe(false);
    expect(isGenerated(ROOT, at(".plastic/plastic.wktree"))).toBe(true);
  });
  it("doesn't confuse folders that start the same", () => {
    expect(isInside(at("a"), at("ab/c"))).toBe(false);
    expect(isInside(at("a"), at("a/c"))).toBe(true);
  });
});
