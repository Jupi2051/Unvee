import { stat, readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { isInside } from "./core/paths";
import type { Repository } from "./repository";

export const BASE_SCHEME = "unvee";

/**
 * The committed version of a working file. Which changeset that is gets decided when it is read.
 * Don't add a query: VS Code's image preview refuses to load addresses that have one.
 */
export function baseUri(file: string): vscode.Uri {
  return vscode.Uri.file(file).with({ scheme: BASE_SCHEME });
}

function workingFile(uri: vscode.Uri): string {
  return uri.with({ scheme: "file", query: "", fragment: "" }).fsPath;
}

/**
 * Serves committed files read-only. A file system is used instead of plain text content so
 * that encodings and image previews work.
 */
export class BaseContentProvider implements vscode.FileSystemProvider {
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  private readonly seen = new Map<string, vscode.Uri>();

  constructor(private readonly findRepository: (file: string) => Repository | undefined) {}

  /** Call when the committed versions may be different, such as after a commit or a pull. */
  invalidate(root: string): void {
    const events = [...this.seen.values()]
      .filter((uri) => isInside(root, workingFile(uri)))
      .map((uri) => ({ type: vscode.FileChangeType.Changed, uri }));
    if (events.length > 0) {
      this.changed.fire(events);
    }
  }

  private async locate(uri: vscode.Uri): Promise<string> {
    this.seen.set(uri.toString(), uri);
    const file = workingFile(uri);
    const cached = await this.findRepository(file)?.baseFile(file);
    if (!cached) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    return cached;
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const info = await stat(await this.locate(uri));
    return {
      type: vscode.FileType.File,
      ctime: info.ctimeMs,
      mtime: info.mtimeMs,
      size: info.size,
      permissions: vscode.FilePermission.Readonly,
    };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return readFile(await this.locate(uri));
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  writeFile(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  delete(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
  rename(): void {
    throw vscode.FileSystemError.NoPermissions();
  }
}
