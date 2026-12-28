import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChangeSet, planCheckin } from "../src/core/changes";
import { branchNameProblem, CmClient } from "../src/core/client";
import { findCm } from "../src/core/cm";
import { findRoots } from "../src/core/discover";

const FAKE = path.resolve(__dirname, "fake-cm/cm");
let root: string;
let client: CmClient;

const at = (p: string) => path.join(root, p);
const write = (p: string, text: string | Buffer) => {
  mkdirSync(path.dirname(at(p)), { recursive: true });
  writeFileSync(at(p), text);
};
const fake = (...args: string[]) => execFileSync(FAKE, args, { cwd: root });
const list = async () => (await client.status()).changes.map((c) => `${c.kind} ${path.relative(root, c.path)}`);
const commit = async (paths: string[], message = "message") => {
  const set = new ChangeSet((await client.status()).changes);
  return client.checkin(planCheckin(set, paths.map(at)), message);
};

// The simulated cm is a script, which Windows can't start directly.
describe.skipIf(process.platform === "win32")("against a simulated cm", () => {
  beforeEach(async () => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "unvee test ")));
    mkdirSync(at(".plastic"));
    client = new CmClient(FAKE, root);
    write("Assets/Player.cs", "one\n");
    write("Assets/Enemy.cs", "enemy\n");
    await commit(["Assets/Player.cs", "Assets/Enemy.cs"], "first");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("commits new files with their folder", async () => {
    expect(await list()).toEqual([]);
    expect(await client.status()).toMatchObject({ location: "/main", changeset: 1, repository: "game@studio@cloud" });
  });

  it("commits only what is staged", async () => {
    write("Assets/Player.cs", "two\n");
    write("Assets/Enemy.cs", "changed\n");
    write("Assets/UI/Menu.cs", "menu");
    write("Assets/UI/Hud.cs", "hud");
    expect(await commit(["Assets/Player.cs", "Assets/UI/Menu.cs"])).toBe(2);
    expect(await list()).toEqual(["modified Assets/Enemy.cs", "untracked Assets/UI/Hud.cs"]);
  });

  it("commits deletes and moves made outside of cm", async () => {
    rmSync(at("Assets/Enemy.cs"));
    execFileSync("mv", [at("Assets/Player.cs"), at("Assets/Hero.cs")]);
    expect((await list()).sort()).toEqual(["deleted Assets/Enemy.cs", "moved Assets/Hero.cs"]);
    await commit(["Assets/Enemy.cs", "Assets/Hero.cs"]);
    expect(await list()).toEqual([]);
  });

  it("keeps quotes, line breaks and other alphabets in messages and names", async () => {
    write("Assets/لاعب & \"x\" $(touch pwned) .cs", "x");
    const message = 'Fix "jump"\n\n$(touch pwned) إصلاح القفز';
    await commit(['Assets/لاعب & "x" $(touch pwned) .cs'], message);
    expect(JSON.parse(readFileSync(at(".plastic/fake.json"), "utf8")).comments["2"]).toBe(message);
    expect(existsSync(at("pwned"))).toBe(false);
    expect(await list()).toEqual([]);
  });

  it("sends very long commits as one changeset", async () => {
    const names = Array.from({ length: 600 }, (_, i) => `Assets/${"long".repeat(12)}${i}.cs`);
    for (const n of names) write(n, n);
    expect(await commit(names)).toBe(2);
    expect(await list()).toEqual([]);
  });

  it("reads committed versions, also of moved files", async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 7]);
    write("Assets/icon.png", bytes);
    await commit(["Assets/icon.png"]);
    write("Assets/icon.png", "different");
    const out = at(".plastic/out");
    await client.getFile(at("Assets/icon.png"), 2, "game@studio@cloud", out);
    expect(readFileSync(out)).toEqual(bytes);
  });

  it("discards edits, deletes, moves and adds", async () => {
    write("Assets/Player.cs", "two\n");
    fake("test-delete", "Assets/Enemy.cs");
    await client.undo([at("Assets/Player.cs"), at("Assets/Enemy.cs")]);
    expect(await list()).toEqual([]);
    fake("test-move", "Assets/Player.cs", "Assets/Hero.cs");
    await client.undo([at("Assets/Hero.cs")]);
    expect(readFileSync(at("Assets/Player.cs"), "utf8")).toBe("one\n");
  });

  it("explains a commit that needs a pull first, and keeps the change", async () => {
    fake("test-remote", "Assets/Remote.cs", "from a teammate");
    write("Assets/Player.cs", "mine");
    await expect(commit(["Assets/Player.cs"])).rejects.toThrow(/Update your workspace first/);
    expect(await list()).toEqual(["modified Assets/Player.cs"]);
  });

  it("pulls", async () => {
    fake("test-remote", "Assets/Remote.cs", "from a teammate");
    await client.update();
    expect(readFileSync(at("Assets/Remote.cs"), "utf8")).toBe("from a teammate");
  });

  it("creates, lists and switches branches, also with a cm that has no --noinput", async () => {
    await client.createBranch("/main/ui", 1);
    await client.switchTo("/main/ui");
    expect(await client.branches()).toEqual(["/main", "/main/ui"]);
    process.env.FAKE_CM_OLD = "1";
    try {
      await client.switchTo("/main");
    } finally {
      delete process.env.FAKE_CM_OLD;
    }
    expect((await client.status()).location).toBe("/main");
  });

  it("reports what cm says when it fails", async () => {
    process.env.FAKE_CM_BROKEN = "1";
    try {
      await expect(client.status()).rejects.toThrow("not configured");
    } finally {
      delete process.env.FAKE_CM_BROKEN;
    }
  });

  it("finds the workspace from inside it, or one level below", async () => {
    expect(await findRoots([at("Assets")])).toEqual([root]);
    expect(await findRoots([path.dirname(root)])).toContain(root);
  });

  it("only uses a cm from full PATH entries", async () => {
    write("cm", "#!/bin/sh\n");
    chmodSync(at("cm"), 0o755);
    const before = process.cwd();
    process.chdir(root);
    try {
      expect(await findCm("", { PATH: `.:${path.dirname(FAKE)}` })).toBe(FAKE);
      expect(await findCm("cm")).toBeUndefined();
      expect(await findCm(FAKE)).toBe(FAKE);
    } finally {
      process.chdir(before);
    }
  });
});

it("checks branch names", () => {
  expect(branchNameProblem("new-ui")).toBeUndefined();
  expect(branchNameProblem("a/b")).toMatch(/slashes/);
  expect(branchNameProblem("a@b")).toMatch(/character/);
  expect(branchNameProblem("UI", ["ui"])).toMatch(/already exists/);
  expect(branchNameProblem("  ")).toMatch(/Enter/);
});
