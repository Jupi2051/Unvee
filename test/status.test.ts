import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { parseBranches, parseStatus } from "../src/core/status";
import { parseXml } from "../src/core/xml";

const ROOT = path.resolve("/work/game");

function statusXml(changes: string, config = "/main/ui@game@studio@cloud", type = "Branch", changeset = "42"): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<StatusOutput>
  <WorkspaceStatus><Status>
    <RepSpec><Server>studio@cloud</Server><Name>game</Name></RepSpec>
    <Changeset>${changeset}</Changeset>
  </Status></WorkspaceStatus>
  <WkConfigType>${type}</WkConfigType>
  <WkConfigName>${config}</WkConfigName>
  ${changes ? `<Changes>${changes}</Changes>` : ""}
</StatusOutput>`;
}
const change = (type: string, p: string, old = "", revision = "enTextFile") =>
  `<Change><Type>${type}</Type><Path>${p}</Path>${old ? `<OldPath>${old}</OldPath>` : "<OldPath />"}<RevisionType>${revision}</RevisionType></Change>`;

describe("parseStatus", () => {
  it("reads the branch, repository and changeset", () => {
    expect(parseStatus(statusXml(""), ROOT)).toEqual({
      location: "/main/ui", onBranch: true, repository: "game@studio@cloud", changeset: 42, changes: [],
    });
  });

  it.each([
    ["CH", "modified"], ["CO", "checkedOut"], ["CO+CH", "modified"], ["CP", "modified"], ["RP", "modified"], ["AD", "added"],
    ["PR", "untracked"], ["DE", "deleted"], ["LD", "deleted"], ["AD+LD", "deleted"],
  ])("maps %s to %s", (code, kind) => {
    expect(parseStatus(statusXml(change(code, "/work/game/a.cs")), ROOT).changes[0].kind).toBe(kind);
  });

  it("leaves out ignored items and the workspace itself", () => {
    expect(parseStatus(statusXml(change("IG", "/work/game/x") + change("CH", "/work/game")), ROOT).changes).toEqual([]);
  });

  it("merges a move and an edit of the same file", () => {
    const { changes } = parseStatus(statusXml(change("CH", "/work/game/b.cs") + change("MV", "/work/game/b.cs", "/work/game/a.cs")), ROOT);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ kind: "moved", oldPath: path.join(ROOT, "a.cs"), codes: ["CH", "MV"] });
  });

  it("keeps unusual names intact", () => {
    const { changes } = parseStatus(statusXml(change("CH", "/work/game/R&amp;D &lt;1&gt;/لاعب &#xE9;.cs") + change("CH", "/work/game/007")), ROOT);
    expect(changes.map((c) => c.path)).toEqual([path.join(ROOT, "007"), path.join(ROOT, "R&D <1>/لاعب é.cs")]);
  });

  it("resolves relative paths and recognizes folders", () => {
    expect(parseStatus(statusXml(change("PR", "Assets/New", "", "enDirectory")), ROOT).changes[0]).toMatchObject({
      path: path.join(ROOT, "Assets/New"), isDirectory: true,
    });
  });

  it("recognizes partial workspaces and changeset views", () => {
    const status = parseStatus(statusXml("", "cs:7@game@studio@cloud", "Changeset", "-1"), ROOT);
    expect(status).toMatchObject({ changeset: -1, onBranch: false, location: "cs:7" });
  });

  it("rejects output it doesn't understand", () => {
    expect(() => parseStatus("not xml", ROOT)).toThrow(/doesn't understand/);
    expect(() => parseXml("<a><b></a>")).toThrow();
    expect(() => parseXml("<a>")).toThrow(/too early/);
  });
});

it("lists branches", () => {
  expect(parseBranches("<PLASTICQUERY><BRANCH><ID>3</ID><NAME>/main/b</NAME></BRANCH><BRANCH><NAME>/main</NAME></BRANCH></PLASTICQUERY>"))
    .toEqual(["/main", "/main/b"]);
});
