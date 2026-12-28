import * as path from "node:path";
import * as vscode from "vscode";
import type { Change, ChangeKind } from "./core/status";

interface Look {
  letter: string;
  label: string;
  color: string;
}

export const LOOKS: Record<ChangeKind, Look> = {
  modified: { letter: "M", label: "Modified", color: "unvee.modifiedForeground" },
  checkedOut: { letter: "C", label: "Checked out", color: "unvee.modifiedForeground" },
  added: { letter: "A", label: "Added", color: "unvee.addedForeground" },
  untracked: { letter: "U", label: "New", color: "unvee.addedForeground" },
  deleted: { letter: "D", label: "Deleted", color: "unvee.deletedForeground" },
  moved: { letter: "R", label: "Moved", color: "unvee.movedForeground" },
};

/** One row in the Source Control panel. */
export class Resource implements vscode.SourceControlResourceState {
  readonly resourceUri: vscode.Uri;
  readonly command: vscode.Command;
  readonly contextValue: string;
  readonly decorations: vscode.SourceControlResourceDecorations;

  constructor(
    readonly root: string,
    readonly change: Change,
  ) {
    this.resourceUri = vscode.Uri.file(change.path);
    this.command = { command: "unvee.openChange", title: "Open Changes", arguments: [this] };
    this.contextValue = change.kind;
    this.decorations = {
      strikeThrough: change.kind === "deleted",
      tooltip: describe(root, change),
    };
  }
}

export function describe(root: string, change: Change): string {
  const label = LOOKS[change.kind].label;
  return change.oldPath ? `${label} from ${path.relative(root, change.oldPath)}` : label;
}
