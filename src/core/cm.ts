import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import * as path from "node:path";

export interface RunOptions {
  cwd: string;
  input?: string;
  timeoutMs?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
}

export class CmError extends Error {
  constructor(
    readonly command: string,
    readonly exitCode: number | null,
    readonly output: string,
  ) {
    super(output.trim() || `cm ${command} failed (exit code ${exitCode ?? "none"})`);
    this.name = "CmError";
  }
}

const INSTALL_FOLDERS: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: ["C:\\Program Files\\PlasticSCM5\\client", "C:\\Program Files (x86)\\PlasticSCM5\\client"],
  darwin: ["/usr/local/bin", "/opt/homebrew/bin", "/Applications/PlasticSCM.app/Contents/MacOS"],
  linux: ["/usr/bin", "/usr/local/bin", "/opt/plasticscm5/client"],
};

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves cm to a full path. Relative PATH entries are skipped, so a `cm` sitting in an opened
 * project is never picked up by accident.
 */
export async function findCm(configured: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (configured) {
    return path.isAbsolute(configured) && (await isExecutable(configured)) ? configured : undefined;
  }
  const name = process.platform === "win32" ? "cm.exe" : "cm";
  const searchPath = env.PATH ?? env.Path ?? "";
  const folders = [
    ...searchPath.split(path.delimiter).map((f) => f.replace(/^"|"$/g, "")),
    ...(INSTALL_FOLDERS[process.platform] ?? []),
  ];
  for (const folder of folders) {
    if (path.isAbsolute(folder) && (await isExecutable(path.join(folder, name)))) {
      return path.join(folder, name);
    }
  }
  return undefined;
}

/** Runs cm without a shell. stdin is closed, so cm can't hang waiting for an answer. */
export function runCm(cmPath: string, args: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmPath, args, { cwd: options.cwd, windowsHide: true, shell: false });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          proc.kill();
        }, options.timeoutMs)
      : undefined;
    proc.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    proc.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(stdout).toString("utf8");
      const err = Buffer.concat(stderr).toString("utf8");
      if (timedOut) {
        reject(new CmError(args[0], code, `cm ${args[0]} took too long and was stopped.`));
      } else if (code !== 0) {
        reject(new CmError(args[0], code, err.trim() ? err : out));
      } else {
        resolve({ stdout: out, stderr: err });
      }
    });
    proc.stdin.on("error", () => undefined); // cm may exit before reading its input
    proc.stdin.end(options.input ?? "");
  });
}
