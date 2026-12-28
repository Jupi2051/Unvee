import * as vscode from "vscode";
import { BASE_SCHEME, BaseContentProvider } from "./baseContent";
import { Commands } from "./commands";
import { CmClient } from "./core/client";
import { findCm } from "./core/cm";
import { findRoots } from "./core/discover";
import { isInside, pathKey } from "./core/paths";
import { DecorationProvider } from "./decorations";
import { Repository } from "./repository";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const unvee = new Unvee(context);
  context.subscriptions.push(unvee);
  await unvee.reload();
}

class Unvee implements vscode.Disposable {
  private readonly repositories = new Map<string, Repository>();
  private readonly output = vscode.window.createOutputChannel("Unvee");
  private readonly base = new BaseContentProvider((file) => this.findFor(file));
  private readonly decorations = new DecorationProvider((uri) => this.findFor(uri.fsPath));
  private reloading: Promise<void> = Promise.resolve();
  private warnedMissing = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    context.subscriptions.push(
      this.output,
      vscode.workspace.registerFileSystemProvider(BASE_SCHEME, this.base, {
        isReadonly: true,
        isCaseSensitive: process.platform !== "win32",
      }),
      vscode.window.registerFileDecorationProvider(this.decorations),
      ...new Commands(() => [...this.repositories.values()], this.output).register(),
      vscode.commands.registerCommand("unvee.setCmPath", () => this.setCmPath()),
      vscode.commands.registerCommand("unvee.retry", () => {
        this.warnedMissing = false;
        return this.reload();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.reload()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("unvee.enabled") || e.affectsConfiguration("unvee.cmPath")) void this.reload();
      }),
    );
  }

  private findFor(file: string): Repository | undefined {
    return [...this.repositories.values()].find((r) => isInside(r.root, file));
  }

  /** Matches the open repositories to the open folders and settings. */
  reload(): Promise<void> {
    this.reloading = this.reloading.then(() => this.doReload()).catch((error) => this.output.appendLine(String(error)));
    return this.reloading;
  }

  private async doReload(): Promise<void> {
    const settings = vscode.workspace.getConfiguration("unvee");
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);
    const roots = settings.get("enabled", true) ? await findRoots(folders) : [];
    const configured = settings.get("cmPath", "").trim();
    const cmPath = roots.length > 0 ? await findCm(configured) : undefined;
    const cmMissing = roots.length > 0 && !cmPath;

    const wanted = new Map(cmPath ? roots.map((r) => [pathKey(r), r]) : []);
    for (const [key, repository] of this.repositories) {
      if (!wanted.has(key) || repository.client.cmPath !== cmPath) {
        repository.dispose();
        this.repositories.delete(key);
      }
    }
    for (const [key, root] of wanted) {
      if (!this.repositories.has(key) && cmPath) this.open(key, root, cmPath);
    }
    await vscode.commands.executeCommand("setContext", "unvee.active", this.repositories.size > 0);
    await vscode.commands.executeCommand("setContext", "unvee.cmMissing", cmMissing);
    this.decorations.refresh();
    if (cmMissing) void this.explainMissing(configured);
  }

  private open(key: string, root: string, cmPath: string): void {
    this.output.appendLine(`Opening ${root} with ${cmPath}`);
    const storage = (this.context.storageUri ?? this.context.globalStorageUri).fsPath;
    const client = new CmClient(cmPath, root, (line) => this.output.appendLine(line));
    const repository = new Repository(client, storage, this.context.workspaceState);
    repository.onDidChange(({ baseChanged }) => {
      this.decorations.refresh();
      if (baseChanged) this.base.invalidate(root);
    });
    this.repositories.set(key, repository);
    // Not awaited: the first status can take a while in a big project.
    void repository.refresh().catch((error: Error) => this.explainFailure(error));
  }

  private async explainMissing(configured: string): Promise<void> {
    if (this.warnedMissing) return;
    this.warnedMissing = true;
    const install = "Install";
    const setPath = "Set Path";
    const answer = await vscode.window.showWarningMessage(
      configured
        ? `Unvee can't find cm at ${configured}.`
        : "This project uses Unity Version Control, but its command-line tool (cm) isn't installed or can't be found.",
      install,
      setPath,
    );
    if (answer === install) {
      await vscode.env.openExternal(vscode.Uri.parse("https://docs.unity.com/en-us/unity-version-control/install-uvcs-cli"));
    } else if (answer === setPath) {
      await this.setCmPath();
    }
  }

  private async explainFailure(error: Error): Promise<void> {
    const showLog = "Show Log";
    const retry = "Try Again";
    const answer = await vscode.window.showErrorMessage(
      `Unvee couldn't read this workspace. If you haven't signed in to Unity Version Control on this computer yet, open its desktop app and sign in first. (${error.message.split(/\r?\n/)[0]})`,
      retry,
      showLog,
    );
    if (answer === showLog) this.output.show();
    if (answer === retry) await vscode.commands.executeCommand("unvee.refresh");
  }

  private async setCmPath(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: "Choose the cm executable",
      openLabel: "Use This File",
      canSelectMany: false,
      filters: process.platform === "win32" ? { "cm.exe": ["exe"] } : undefined,
    });
    if (picked?.[0]) {
      this.warnedMissing = false;
      await vscode.workspace
        .getConfiguration("unvee")
        .update("cmPath", picked[0].fsPath, vscode.ConfigurationTarget.Global);
    }
  }

  dispose(): void {
    for (const repository of this.repositories.values()) repository.dispose();
    this.repositories.clear();
  }
}
