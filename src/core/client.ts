import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { CheckinPlan } from "./changes";
import { CmError, runCm, type RunResult } from "./cm";
import { parseBranches, parseStatus, type Status } from "./status";

/** Windows allows about 32,000 characters for a whole command line. */
const MAX_ARGS_LENGTH = 28_000;

export type Log = (line: string) => void;

export class CmClient {
  constructor(
    readonly cmPath: string,
    readonly root: string,
    private readonly log: Log = () => undefined,
  ) {}

  private async run(args: string[], options: { input?: string; timeoutMs?: number } = {}): Promise<RunResult> {
    const started = Date.now();
    const shown = args.length > 12 ? [...args.slice(0, 12), `(+${args.length - 12} more)`] : args;
    try {
      const result = await runCm(this.cmPath, args, { cwd: this.root, ...options });
      this.log(`cm ${shown.join(" ")}  [${Date.now() - started} ms]`);
      return result;
    } catch (error) {
      this.log(`cm ${shown.join(" ")}  [failed]\n${(error as Error).message}`);
      throw error;
    }
  }

  /** Runs a command that may stop to ask a question. Older versions of cm don't know --noinput. */
  private async runNoInput(args: string[]): Promise<void> {
    try {
      await this.run([...args, "--noinput"]);
    } catch (error) {
      if (!(error instanceof CmError) || !/noinput/i.test(error.output)) {
        throw error;
      }
      await this.run(args);
    }
  }

  /** Results go through a UTF-8 file, because the console encoding on Windows garbles other alphabets. */
  private async withTempFile<T>(name: string, use: (file: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(path.join(tmpdir(), "unvee-"));
    try {
      return await use(path.join(dir, name));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  status(): Promise<Status> {
    return this.withTempFile("status.xml", async (file) => {
      await this.run(["status", this.root, `--xml=${file}`, "--encoding=utf-8", "--fp"], { timeoutMs: 300_000 });
      return parseStatus(await readFile(file, "utf8"), this.root);
    });
  }

  branches(): Promise<string[]> {
    return this.withTempFile("branches.xml", async (file) => {
      await this.run(["find", "branches", `--xml=${file}`, "--encoding=utf-8"], { timeoutMs: 120_000 });
      return parseBranches(await readFile(file, "utf8"));
    });
  }

  /** Splits long path lists over several calls. Only for commands where that is harmless. */
  private async runInBatches(command: string[], paths: string[]): Promise<void> {
    let batch: string[] = [];
    let length = 0;
    for (const p of paths) {
      if (batch.length > 0 && length + p.length + 3 > MAX_ARGS_LENGTH) {
        await this.run([...command, ...batch]);
        batch = [];
        length = 0;
      }
      batch.push(p);
      length += p.length + 3;
    }
    if (batch.length > 0) {
      await this.run([...command, ...batch]);
    }
  }

  /** Checks in one changeset and returns its number when cm reports it. */
  async checkin(plan: CheckinPlan, message: string): Promise<number | undefined> {
    const tooLong = plan.checkin.reduce((sum, p) => sum + p.length + 3, 0) > MAX_ARGS_LENGTH;
    if (tooLong && process.platform === "win32" && plan.checkin.some((p) => /[^\x20-\x7e]/.test(p))) {
      throw new Error("That's too many files with non-English names for one commit. Stage and commit them in smaller parts.");
    }
    await this.runInBatches(["add"], plan.add);
    await this.runInBatches(["add", "-R"], plan.addRecursive);
    return this.withTempFile("comment.txt", async (file) => {
      await writeFile(file, message, "utf8");
      // --all: include files edited, moved or deleted without telling cm first.
      const args = ["checkin", ...(tooLong ? ["-"] : plan.checkin), "--all", `-commentsfile=${file}`, "--machinereadable"];
      const { stdout } = await this.run(args, { input: tooLong ? plan.checkin.join("\n") + "\n\n" : undefined });
      const changeset = /\bcs:(\d+)@/.exec(stdout);
      return changeset ? Number(changeset[1]) : undefined;
    });
  }

  undo(paths: string[], recursive = false): Promise<void> {
    return this.runInBatches(recursive ? ["undo", "-r"] : ["undo"], paths);
  }

  update(): Promise<void> {
    return this.runNoInput(["update", this.root]);
  }

  switchTo(branch: string): Promise<void> {
    return this.runNoInput(["switch", `br:${branch}`]);
  }

  async createBranch(branch: string, changeset: number): Promise<void> {
    await this.run(["branch", "create", `br:${branch}`, `--changeset=${changeset}`]);
  }

  /** Writes a file as it was in a changeset. */
  async getFile(p: string, changeset: number, repository: string, output: string): Promise<void> {
    const serverPath = "/" + path.relative(this.root, p).split(path.sep).join("/");
    await this.run(["getfile", `serverpath:${serverPath}#cs:${changeset}@${repository}`, `--file=${output}`], {
      timeoutMs: 120_000,
    });
  }
}

const BAD_BRANCH_CHARACTERS = /[@#?*:"'\\<>|\x00-\x1f]/;

/** Returns what is wrong with a new branch name, or undefined when it's fine. */
export function branchNameProblem(name: string, siblings: string[] = []): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a name";
  if (trimmed.includes("/")) return "Use a single name, without slashes";
  if (BAD_BRANCH_CHARACTERS.test(trimmed)) return "That name has a character Unity Version Control doesn't allow";
  if (siblings.some((s) => s.toLowerCase() === trimmed.toLowerCase())) return "A branch with that name already exists here";
  return undefined;
}
