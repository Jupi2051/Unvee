import * as path from "node:path";
import * as vscode from "vscode";
import { baseUri } from "./baseContent";
import { fileType } from "./binary";
import { branchNameProblem } from "./core/client";
import { isInside } from "./core/paths";
import type { Change } from "./core/status";
import type { Repository } from "./repository";
import { Resource } from "./resource";

const MAX_NAMES = 10;

export class Commands {
  constructor(
    private readonly repositories: () => Repository[],
    private readonly output: vscode.OutputChannel,
  ) {}

  register(): vscode.Disposable[] {
    const command = (name: string, run: (...args: never[]) => unknown) =>
      vscode.commands.registerCommand(`unvee.${name}`, async (...args: unknown[]) => {
        try {
          await run(...(args as never[]));
        } catch (error) {
          await this.showError(error as Error);
        }
      });
    return [
      command("refresh", this.withRepository((r) => r.refresh())),
      command("commit", this.withRepository((r) => this.commit(r))),
      command("pull", this.withRepository((r) => this.pull(r))),
      command("switchBranch", this.withRepository((r) => this.switchBranch(r))),
      command("createBranch", this.withRepository((r) => this.createBranch(r))),
      command("stageAll", this.withRepository((r) => r.stage(r.unstagedChanges.map((c) => c.path)))),
      command("unstageAll", this.withRepository((r) => r.unstage(r.stagedChanges.map((c) => c.path)))),
      command("discardAll", this.withRepository((r) => this.discard(r, r.unstagedChanges))),
      command("stage", this.withResources((r, changes) => r.stage(changes.map((c) => c.path)))),
      command("unstage", this.withResources((r, changes) => r.unstage(changes.map((c) => c.path)))),
      command("discard", this.withResources((r, changes) => this.discard(r, changes))),
      command("openChange", this.withResources(async (r, changes) => {
        for (const change of changes) await this.openChange(r, change);
      })),
      command("openFile", this.withResources(async (_, changes) => {
        for (const change of changes) await openWorkingFile(change);
      })),
      command("showLog", () => this.output.show()),
    ];
  }

  private async showError(error: Error): Promise<void> {
    this.output.appendLine(error.stack ?? error.message);
    const firstLines = error.message.trim().split(/\r?\n/).slice(0, 3).join(" ");
    if ((await vscode.window.showErrorMessage(`Unvee: ${firstLines}`, "Show Log")) === "Show Log") {
      this.output.show();
    }
  }

  // ---- Working out what a command applies to ----

  private withRepository(run: (repository: Repository) => unknown) {
    return async (context?: unknown) => {
      const repository = await this.pickRepository(context);
      if (repository) await run(repository);
    };
  }

  /** The argument is a source control, a group, or nothing when started from the command palette. */
  private async pickRepository(context: unknown): Promise<Repository | undefined> {
    const all = this.repositories();
    const fromPanel = all.find((r) => r.sourceControl === context);
    if (fromPanel) return fromPanel;
    const states = (context as vscode.SourceControlResourceGroup | undefined)?.resourceStates;
    const first = states?.[0];
    if (first instanceof Resource) return all.find((r) => r.root === first.root);
    if (all.length <= 1) return all[0];
    const active = vscode.window.activeTextEditor?.document.uri;
    const current = active?.scheme === "file" ? all.find((r) => isInside(r.root, active.fsPath)) : undefined;
    if (current) return current;
    const picked = await vscode.window.showQuickPick(
      all.map((repository) => ({ label: path.basename(repository.root), description: repository.root, repository })),
      { placeHolder: "Choose a workspace" },
    );
    return picked?.repository;
  }

  private withResources(run: (repository: Repository, changes: Change[]) => unknown) {
    return async (...args: unknown[]) => {
      const resources = args.flat().filter((a): a is Resource => a instanceof Resource);
      for (const repository of this.repositories()) {
        const mine = new Set(resources.filter((r) => r.root === repository.root).map((r) => r.change));
        if (mine.size > 0) await run(repository, [...mine]);
      }
    };
  }

  // ---- Commands ----

  /** Partial workspaces need different cm commands, so only looking at changes is supported there. */
  private async blockPartial(repository: Repository): Promise<boolean> {
    if (!repository.isPartial) return false;
    await vscode.window.showWarningMessage(
      "This is a partial (Gluon) workspace. Unvee can show its changes, but can't commit, pull, discard or switch branches in it yet.",
    );
    return true;
  }

  private async commit(repository: Repository): Promise<void> {
    if (await this.blockPartial(repository)) return;
    const message = repository.sourceControl.inputBox.value.trim();
    await repository.refresh();
    if (repository.changes.all.length === 0) {
      void vscode.window.showInformationMessage("There are no changes to commit.");
      return;
    }
    if (!message) {
      void vscode.window.showWarningMessage("Write a commit message first.");
      return;
    }
    if (repository.stagedChanges.length === 0) {
      const stageAll = "Stage All & Commit";
      const answer = await vscode.window.showWarningMessage(
        "Nothing is staged. Do you want to stage all your changes and commit them?",
        { modal: true, detail: "They go straight to the server." },
        stageAll,
      );
      if (answer !== stageAll) return;
      repository.stage(repository.unstagedChanges.map((c) => c.path));
    }
    if (!(await this.saveOpenFiles(repository))) return;

    let plan = repository.planCheckin();
    if (plan.sweptIn.length > 0) {
      const include = "Stage These Too";
      const answer = await vscode.window.showWarningMessage(
        "Some unstaged changes would be committed as well.",
        {
          modal: true,
          detail: `Unity Version Control commits a new or moved folder together with the tracked changes inside it:\n\n${names(repository, plan.sweptIn)}`,
        },
        include,
      );
      if (answer !== include) return;
      repository.stage(plan.sweptIn.map((c) => c.path));
      plan = repository.planCheckin();
      if (plan.sweptIn.length > 0) {
        throw new Error("These changes can't be separated from the rest of their folder. Stage the whole folder and try again.");
      }
    }
    const changeset = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Committing and pushing..." },
      () => repository.commit(plan, message),
    );
    vscode.window.setStatusBarMessage(`$(check) Committed${changeset ? ` as changeset ${changeset}` : ""}`, 5000);
  }

  private async saveOpenFiles(repository: Repository): Promise<boolean> {
    const unsaved = vscode.workspace.textDocuments.filter(
      (d) => d.isDirty && d.uri.scheme === "file" && isInside(repository.root, d.uri.fsPath),
    );
    if (unsaved.length === 0) return true;
    const save = "Save All & Commit";
    const skip = "Commit Without Saving";
    const answer = await vscode.window.showWarningMessage(
      unsaved.length === 1
        ? `${path.basename(unsaved[0].uri.fsPath)} has unsaved edits.`
        : `${unsaved.length} files have unsaved edits.`,
      { modal: true, detail: "Unsaved edits won't be part of the commit." },
      save,
      skip,
    );
    if (answer === save) {
      for (const document of unsaved) {
        if (!(await document.save())) return false;
      }
      return true;
    }
    return answer === skip;
  }

  private async pull(repository: Repository): Promise<void> {
    if (await this.blockPartial(repository)) return;
    await repository.refresh();
    const pending = trackedChanges(repository);
    if (pending.length > 0) {
      const pull = "Pull Anyway";
      const answer = await vscode.window.showWarningMessage(
        "You have changes you haven't committed.",
        { modal: true, detail: "If someone else changed the same files, Unity Version Control will need to merge them. Committing first is safer." },
        pull,
      );
      if (answer !== pull) return;
    }
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Pulling the latest changes..." },
      () => repository.pull(),
    );
    vscode.window.setStatusBarMessage("$(check) Up to date", 5000);
  }

  /** cm refuses to switch with pending changes, so explain that before starting. */
  private async readyToSwitch(repository: Repository): Promise<boolean> {
    if (await this.blockPartial(repository)) return false;
    await repository.refresh();
    const pending = trackedChanges(repository);
    if (pending.length === 0) return true;
    await vscode.window.showWarningMessage("Commit or discard your changes before switching branches.", {
      modal: true,
      detail: names(repository, pending),
    });
    return false;
  }

  private async switchBranch(repository: Repository): Promise<void> {
    if (!(await this.readyToSwitch(repository))) return;
    const current = repository.status?.onBranch ? repository.status.location : undefined;
    const create = "$(plus) Create new branch...";
    const items = repository.client.branches().then((branches) => [
      { label: create },
      ...branches.map((b) => ({ label: b, description: b === current ? "current" : undefined })),
    ]);
    const picked = await vscode.window.showQuickPick(items, { placeHolder: "Switch to a branch" });
    if (picked?.label === create) return this.createBranch(repository);
    if (picked && picked.label !== current) {
      await this.whileSwitching(picked.label, () => repository.switchTo(picked.label));
    }
  }

  private async createBranch(repository: Repository): Promise<void> {
    if (!(await this.readyToSwitch(repository))) return;
    const branches = await repository.client.branches();
    const parent = repository.status?.onBranch ? repository.status.location : "/main";
    const siblings = branches.filter((b) => path.posix.dirname(b) === parent).map((b) => path.posix.basename(b));
    const name = await vscode.window.showInputBox({
      title: `New branch under ${parent}`,
      prompt: "It starts from what you have now, and you'll be switched to it.",
      validateInput: (value) => (value ? branchNameProblem(value, siblings) : undefined),
    });
    if (!name || branchNameProblem(name, siblings)) return;
    const branch = `${parent}/${name.trim()}`;
    await this.whileSwitching(branch, () => repository.createBranch(branch));
  }

  private async whileSwitching(branch: string, run: () => Promise<void>): Promise<void> {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Switching to ${branch}...` },
      run,
    );
  }

  private async discard(repository: Repository, selected: Change[]): Promise<void> {
    if (selected.length === 0 || (await this.blockPartial(repository))) return;
    const changes = withOrphanedMeta(repository, selected);
    const fresh = changes.filter((c) => c.kind === "untracked");
    const added = changes.filter((c) => c.kind === "added");
    const details = [names(repository, changes)];
    if (fresh.length > 0) details.push(`New files go to the ${process.platform === "win32" ? "Recycle Bin" : "trash"}.`);
    if (added.length > 0) details.push("Added files stay on disk and go back to being new.");
    if (changes.some((c) => ["modified", "checkedOut", "moved"].includes(c.kind))) details.push("Edits to existing files can't be recovered.");
    const confirm = changes.length === 1 ? "Discard Change" : `Discard ${changes.length} Changes`;
    const answer = await vscode.window.showWarningMessage(
      changes.length === 1
        ? `Discard the change to ${path.basename(changes[0].path)}?`
        : `Discard ${changes.length} changes?`,
      { modal: true, detail: details.join("\n\n") },
      confirm,
    );
    if (answer === confirm) await repository.discard(changes);
  }

  private async openChange(repository: Repository, change: Change): Promise<void> {
    const name = path.basename(change.path);
    const file = vscode.Uri.file(change.path);
    if (change.isDirectory) {
      if (change.kind === "deleted") {
        void vscode.window.showInformationMessage(`The folder ${name} was deleted.`);
      } else {
        await vscode.commands.executeCommand("revealInExplorer", file);
      }
      return;
    }
    if (change.kind === "untracked" || change.kind === "added") {
      await openWorkingFile(change);
      return;
    }
    const base = baseUri(change.path);
    if ((await fileType(change.path)) === "binary") {
      const open = "Open File";
      const message = change.kind === "deleted" ? `${name} was deleted.` : `${name} is a binary file, so there is no diff to show.`;
      const answer = await vscode.window.showInformationMessage(message, ...(change.kind === "deleted" ? [] : [open]));
      if (answer === open) await vscode.commands.executeCommand("vscode.open", file);
      return;
    }
    if (!(await repository.baseFile(change.path))) {
      throw new Error(`Couldn't get the committed version of ${name}. The log has the details.`);
    }
    if (change.kind === "deleted") {
      await vscode.commands.executeCommand("vscode.open", base, { preview: true }, `${name} (Deleted)`);
      return;
    }
    const oldName = change.oldPath && path.basename(change.oldPath);
    const title = oldName && oldName !== name ? `${oldName} → ${name}` : `${name} (Working Tree)`;
    await vscode.commands.executeCommand("vscode.diff", base, file, title, { preview: true });
  }
}

function openWorkingFile(change: Change): Thenable<unknown> {
  const uri = vscode.Uri.file(change.path);
  return vscode.commands.executeCommand(change.isDirectory ? "revealInExplorer" : "vscode.open", uri);
}

function trackedChanges(repository: Repository): Change[] {
  return repository.changes.all.filter((c) => c.kind !== "untracked");
}

/**
 * Undoing a new, deleted or moved asset without its .meta would break it in Unity. A plain edit
 * to a .meta is separate work, so that one is left alone.
 */
function withOrphanedMeta(repository: Repository, selected: Change[]): Change[] {
  const result = new Set(selected);
  if (vscode.workspace.getConfiguration("unvee").get("pairMetaFiles", true)) {
    for (const change of selected) {
      const other = repository.changes.counterpart(change.path);
      if (other && other.kind === change.kind && change.kind !== "modified" && change.kind !== "checkedOut") {
        result.add(other);
      }
    }
  }
  return [...result];
}

function names(repository: Repository, changes: Change[]): string {
  const shown = changes.slice(0, MAX_NAMES).map((c) => path.relative(repository.root, c.path));
  const rest = changes.length - shown.length;
  return [...shown, ...(rest > 0 ? [`and ${rest} more`] : [])].join("\n");
}
