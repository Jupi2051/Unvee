import * as path from "node:path";
import { pathKey } from "./paths";
import { child, childText, parseXml } from "./xml";

export type ChangeKind = "modified" | "checkedOut" | "added" | "untracked" | "deleted" | "moved";

export interface Change {
  path: string;
  /** Where a moved item was in the loaded changeset. */
  oldPath?: string;
  kind: ChangeKind;
  /** Raw codes from cm: AD, CH, CO, CP, RP, DE, LD, MV, LM, PR. */
  codes: string[];
  isDirectory: boolean;
}

export interface Status {
  /** Branch, changeset or label the workspace is on, without the repository. */
  location: string;
  onBranch: boolean;
  repository: string;
  /** -1 in partial (Gluon) workspaces. */
  changeset: number;
  changes: Change[];
}

function kindOf(codes: string[]): ChangeKind | undefined {
  const has = (...wanted: string[]) => wanted.some((c) => codes.includes(c));
  if (has("DE", "LD")) return "deleted";
  if (has("MV", "LM")) return "moved";
  if (has("AD")) return "added";
  if (has("CH", "CP", "RP")) return "modified";
  if (has("CO")) return "checkedOut";
  if (has("PR")) return "untracked";
  return undefined; // Ignored, hidden or cloaked items
}

/** Reads `cm status --xml --fp`. The same path can appear once per kind of change. */
export function parseStatus(xml: string, root: string): Status {
  const output = child(parseXml(xml), "StatusOutput");
  const status = child(output, "WorkspaceStatus", "Status");
  if (!status) {
    throw new Error("cm status returned something Unvee doesn't understand");
  }
  const repository = `${childText(status, "RepSpec", "Name")}@${childText(status, "RepSpec", "Server")}`;
  const changeset = Number.parseInt(childText(status, "Changeset"), 10);
  const configName = childText(output, "WkConfigName");
  const suffix = `@${repository}`;

  const merged = new Map<string, { path: string; oldPath?: string; codes: string[]; isDirectory: boolean }>();
  for (const node of child(output, "Changes")?.children ?? []) {
    const rawPath = childText(node, "Path");
    if (node.name !== "Change" || !rawPath) {
      continue;
    }
    const fullPath = path.resolve(root, rawPath);
    const oldPath = childText(node, "OldPath");
    const key = pathKey(fullPath);
    const entry = merged.get(key) ?? { path: fullPath, codes: [], isDirectory: false };
    entry.codes.push(...childText(node, "Type").trim().split("+").filter((c) => c && !entry.codes.includes(c)));
    entry.oldPath ??= oldPath ? path.resolve(root, oldPath) : undefined;
    entry.isDirectory ||= /directory/i.test(childText(node, "RevisionType"));
    merged.set(key, entry);
  }

  const changes: Change[] = [];
  for (const entry of merged.values()) {
    const kind = kindOf(entry.codes);
    if (kind && pathKey(entry.path) !== pathKey(root)) {
      changes.push({ ...entry, kind, oldPath: kind === "moved" ? entry.oldPath : undefined });
    }
  }
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    location: configName.endsWith(suffix) ? configName.slice(0, -suffix.length) : configName,
    onBranch: childText(output, "WkConfigType").trim() === "Branch",
    repository,
    changeset: Number.isNaN(changeset) ? -1 : changeset,
    changes,
  };
}

export function parseBranches(xml: string): string[] {
  return (child(parseXml(xml), "PLASTICQUERY")?.children ?? [])
    .filter((n) => n.name === "BRANCH")
    .map((n) => childText(n, "NAME"))
    .filter(Boolean)
    .sort();
}
