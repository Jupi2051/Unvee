import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { baseUri } from "./baseContent";
import { ChangeSet, planCheckin, type CheckinPlan } from "./core/changes";
import type { CmClient } from "./core/client";
import { isGenerated, isInside, pathKey } from "./core/paths";
import type { Change, Status } from "./core/status";
import { Resource } from "./resource";

const REFRESH_DELAY_MS = 800;
const FOCUS_REFRESH_INTERVAL_MS = 5_000;

export class Repository implements vscode.Disposable, vscode.QuickDiffProvider {
  readonly sourceControl: vscode.SourceControl;
  private readonly stagedGroup: vscode.SourceControlResourceGroup;
  private readonly changesGroup: vscode.SourceControlResourceGroup;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<{ baseChanged: boolean }>();
  readonly onDidChange = this.changed.event;

  status: Status | undefined;
  changes = new ChangeSet([]);
  lastError: string | undefined;
  private staged: Map<string, string>;

  private queue: Promise<unknown> = Promise.resolve();
  private refreshTimer: NodeJS.Timeout | undefined;
  private pendingRefresh: Promise<void> | undefined;
  private lastRefresh = 0;
  private readonly baseFiles = new Map<string, Promise<string | undefined>>();
  private readonly missingBases = new Set<string>();
  private readonly cacheDir: string;
  private disposed = false;

  constructor(
    readonly client: CmClient,
    storageDir: string,
    private readonly memory: vscode.Memento,
  ) {
    const root = client.root;
    this.cacheDir = path.join(storageDir, "base", createHash("sha1").update(pathKey(root)).digest("hex").slice(0, 16));
    this.staged = new Map(memory.get<string[]>(this.stagedKey, []).map((p) => [pathKey(p), p]));

    const uri = vscode.Uri.file(root);
    this.sourceControl = vscode.scm.createSourceControl("unvee", `Unvee: ${path.basename(root)}`, uri);
    this.sourceControl.acceptInputCommand = { command: "unvee.commit", title: "Commit & Push", arguments: [this.sourceControl] };
    this.sourceControl.quickDiffProvider = this;
    this.sourceControl.inputBox.placeholder = "Message (Ctrl+Enter to commit & push)";
    this.stagedGroup = this.sourceControl.createResourceGroup("staged", "Staged Changes");
    this.stagedGroup.hideWhenEmpty = true;
    this.changesGroup = this.sourceControl.createResourceGroup("changes", "Changes");
    this.disposables.push(this.sourceControl, this.stagedGroup, this.changesGroup, this.changed);
    this.watch();
    this.render();
  }

  get root(): string {
    return this.client.root;
  }

  private get stagedKey(): string {
    return `staged:${pathKey(this.root)}`;
  }

  get isPartial(): boolean {
    return this.status?.changeset === -1;
  }

  // ---- Keeping the list current ----

  private watch(): void {
    const enabled = () => vscode.workspace.getConfiguration("unvee").get("autoRefresh", true);
    const onFile = (uri: vscode.Uri) => {
      if (enabled() && !isGenerated(this.root, uri.fsPath)) {
        this.scheduleRefresh();
      }
    };
    const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.root, "**"));
    files.onDidChange(onFile);
    files.onDidCreate(onFile);
    files.onDidDelete(onFile);
    // Written when the Unity Editor or the desktop app switches branches.
    const selector = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.join(this.root, ".plastic")), "plastic.selector"),
    );
    selector.onDidChange(() => enabled() && this.scheduleRefresh());
    this.disposables.push(
      files,
      selector,
      vscode.window.onDidChangeWindowState((window) => {
        if (window.focused && enabled() && Date.now() - this.lastRefresh > FOCUS_REFRESH_INTERVAL_MS) {
          this.scheduleRefresh();
        }
      }),
    );
  }

  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh().catch(() => undefined), REFRESH_DELAY_MS);
  }

  /** Runs one cm operation at a time, since they all touch the same workspace files. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  refresh(): Promise<void> {
    if (!this.pendingRefresh) {
      this.pendingRefresh = this.enqueue(() => {
        this.pendingRefresh = undefined; // Changes from here on need another refresh
        return this.loadStatus();
      });
    }
    return this.pendingRefresh;
  }

  private async loadStatus(): Promise<void> {
    clearTimeout(this.refreshTimer);
    try {
      const status = await vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl }, () =>
        this.client.status(),
      );
      if (this.disposed) return;
      const before = this.status;
      const movesBefore = moveList(this.changes);
      this.status = status;
      this.changes = new ChangeSet(status.changes);
      this.lastError = undefined;
      for (const [key, p] of this.staged) {
        if (!this.changes.get(p)) this.staged.delete(key);
      }
      this.saveStaged();
      const baseChanged =
        before?.changeset !== status.changeset ||
        before?.repository !== status.repository ||
        movesBefore !== moveList(this.changes);
      for (const key of this.missingBases) {
        this.baseFiles.delete(key); // Try again: it may only have been a network problem
      }
      this.missingBases.clear();
      if (baseChanged) {
        this.baseFiles.clear();
        void this.pruneCache(status.changeset);
      }
      this.render();
      this.changed.fire({ baseChanged });
    } catch (error) {
      if (this.disposed) return;
      this.lastError = (error as Error).message;
      this.render();
      throw error;
    } finally {
      this.lastRefresh = Date.now();
    }
  }

  private render(): void {
    const isStaged = (c: Change) => this.staged.has(pathKey(c.path));
    const rows = this.changes.visible.map((c) => ({ staged: isStaged(c), row: new Resource(this.root, c) }));
    this.stagedGroup.resourceStates = rows.filter((r) => r.staged).map((r) => r.row);
    this.changesGroup.resourceStates = rows.filter((r) => !r.staged).map((r) => r.row);
    this.sourceControl.count = rows.length;

    const args = [this.sourceControl];
    const bar: vscode.Command[] = [];
    if (this.lastError) {
      bar.push({ command: "unvee.showLog", title: "$(error) Unvee", tooltip: this.lastError, arguments: args });
    } else if (this.status) {
      const icon = this.status.onBranch ? "$(git-branch)" : "$(git-commit)";
      bar.push({
        command: "unvee.switchBranch",
        title: `${icon} ${this.status.location}`,
        tooltip: `${this.status.repository}, changeset ${this.status.changeset}. Click to switch branch.`,
        arguments: args,
      });
      bar.push({ command: "unvee.pull", title: "$(repo-pull)", tooltip: "Pull the latest changes", arguments: args });
    }
    this.sourceControl.statusBarCommands = bar;
  }

  // ---- Staging. This list lives in Unvee: cm has no staging area. ----

  get stagedChanges(): Change[] {
    return this.changes.all.filter((c) => this.staged.has(pathKey(c.path)));
  }

  get unstagedChanges(): Change[] {
    return this.changes.visible.filter((c) => !this.staged.has(pathKey(c.path)));
  }

  private get pairMeta(): boolean {
    return vscode.workspace.getConfiguration("unvee").get("pairMetaFiles", true);
  }

  stage(paths: string[]): void {
    for (const p of this.pairMeta ? this.changes.withMeta(paths) : paths) {
      this.staged.set(pathKey(p), p);
    }
    this.saveStaged();
    this.render();
  }

  unstage(paths: string[]): void {
    const all = this.pairMeta ? this.changes.withMetaForUnstage(paths, [...this.staged.values()]) : paths;
    for (const p of all) {
      this.staged.delete(pathKey(p));
    }
    this.saveStaged();
    this.render();
  }

  private saveStaged(): void {
    void this.memory.update(this.stagedKey, this.staged.size > 0 ? [...this.staged.values()] : undefined);
  }

  // ---- Operations ----

  planCheckin(): CheckinPlan {
    return planCheckin(this.changes, [...this.staged.values()]);
  }

  /** Runs an operation and always reloads the list after it, because a failure can be partial. */
  private async change<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await this.enqueue(task);
    } finally {
      await this.refresh().catch(() => undefined);
    }
  }

  commit(plan: CheckinPlan, message: string): Promise<number | undefined> {
    return this.change(async () => {
      const changeset = await this.client.checkin(plan, message);
      this.staged.clear();
      this.saveStaged();
      this.sourceControl.inputBox.value = "";
      return changeset;
    });
  }

  pull(): Promise<void> {
    return this.change(() => this.client.update());
  }

  switchTo(branch: string): Promise<void> {
    return this.change(() => this.client.switchTo(branch));
  }

  createBranch(branch: string): Promise<void> {
    const changeset = this.status?.changeset ?? -1;
    return this.change(async () => {
      await this.client.createBranch(branch, changeset);
      await this.client.switchTo(branch);
    });
  }

  discard(changes: Change[]): Promise<void> {
    return this.change(async () => {
      const ordered = [...changes].sort((a, b) => a.path.length - b.path.length);
      const undo: string[] = [];
      const undoFolders: string[] = [];
      for (const change of ordered) {
        if (change.kind === "untracked") {
          await vscode.workspace.fs.delete(vscode.Uri.file(change.path), { recursive: true, useTrash: true });
        } else if (change.codes.includes("LM") && change.oldPath) {
          // cm doesn't know about this move yet, so put the file back and undo any edits to it.
          await moveBack(change.path, change.oldPath);
          undo.push(change.oldPath);
        } else if (change.kind === "deleted" && change.isDirectory) {
          undoFolders.push(change.path);
        } else {
          undo.push(change.path);
        }
      }
      // Bring deleted folders back before the files in them.
      const deletedParents = new Set<string>();
      for (const p of undo) {
        for (const c of this.changes.all) {
          if (c.isDirectory && c.kind === "deleted" && isInside(c.path, p)) deletedParents.add(c.path);
        }
      }
      await this.client.undo([...deletedParents].sort((a, b) => a.length - b.length));
      await this.client.undo(undoFolders, true);
      await this.client.undo(undo);
    });
  }

  // ---- Committed versions ----

  provideOriginalResource(uri: vscode.Uri): vscode.Uri | undefined {
    if (uri.scheme !== "file" || !isInside(this.root, uri.fsPath) || isGenerated(this.root, uri.fsPath)) {
      return undefined;
    }
    const kind = this.changes.get(uri.fsPath)?.kind;
    return kind === "untracked" || kind === "added" ? undefined : baseUri(uri.fsPath);
  }

  /** Local copy of the committed version of a file, or undefined when there is none. */
  async baseFile(file: string): Promise<string | undefined> {
    if (!this.status) {
      await this.refresh().catch(() => undefined);
    }
    const status = this.status;
    if (!status || status.changeset < 0) {
      return undefined;
    }
    const change = this.changes.get(file);
    if (change?.kind === "untracked" || change?.kind === "added") {
      return undefined;
    }
    const source = change?.oldPath ?? this.beforeFolderMove(file);
    const key = pathKey(source);
    let result = this.baseFiles.get(key);
    if (!result) {
      result = this.fetchBase(source, status);
      this.baseFiles.set(key, result);
    }
    const found = await result;
    if (!found) {
      this.missingBases.add(key);
    }
    return found;
  }

  /** A file inside a moved folder isn't listed itself, but its committed version is at the old place. */
  private beforeFolderMove(file: string): string {
    for (const c of this.changes.all) {
      if (c.isDirectory && c.oldPath && isInside(c.path, file)) {
        return path.join(c.oldPath, path.relative(c.path, file));
      }
    }
    return file;
  }

  private async fetchBase(file: string, status: Status): Promise<string | undefined> {
    const name = createHash("sha1").update(`${status.repository}\n${pathKey(file)}`).digest("hex");
    const target = path.join(this.cacheDir, String(status.changeset), name);
    if (await stat(target).catch(() => undefined)) {
      return target;
    }
    const partial = `${target}.${process.pid}.${Date.now()}.partial`;
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await this.client.getFile(file, status.changeset, status.repository, partial);
      await rename(partial, target);
      return target;
    } catch {
      await rm(partial, { force: true });
      return undefined; // Ignored files and files outside version control end up here
    }
  }

  private async pruneCache(keep: number): Promise<void> {
    for (const name of await readdir(this.cacheDir).catch(() => [] as string[])) {
      if (name !== String(keep)) {
        await rm(path.join(this.cacheDir, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.refreshTimer);
    vscode.Disposable.from(...this.disposables).dispose();
  }
}

function moveList(changes: ChangeSet): string {
  return changes.all.filter((c) => c.oldPath).map((c) => `${c.oldPath}\n${c.path}`).join("\n");
}

async function moveBack(from: string, to: string): Promise<void> {
  // A rename that only changes upper or lower case finds "itself" at the old path on Windows and macOS.
  const caseOnly = from.toLowerCase() === to.toLowerCase();
  if (!caseOnly && (await stat(to).catch(() => undefined))) {
    throw new Error(`Can't move ${path.basename(from)} back, because there is another file at ${to}.`);
  }
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
}
