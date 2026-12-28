import * as vscode from "vscode";
import type { Repository } from "./repository";
import { describe, LOOKS } from "./resource";

/** Status letters and colors in the Source Control panel and the file explorer. */
export class DecorationProvider implements vscode.FileDecorationProvider {
  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeFileDecorations = this.changed.event;

  constructor(private readonly findFor: (uri: vscode.Uri) => Repository | undefined) {}

  refresh(): void {
    this.changed.fire(undefined);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== "file") return undefined;
    const repository = this.findFor(uri);
    const change = repository?.changes.get(uri.fsPath);
    if (!repository || !change) return undefined;
    const look = LOOKS[change.kind];
    const decoration = new vscode.FileDecoration(
      look.letter,
      describe(repository.root, change),
      new vscode.ThemeColor(look.color),
    );
    decoration.propagate = change.kind !== "deleted";
    return decoration;
  }
}
