import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

export type RunOptions = {
  env?: Record<string, string>;
  cwd?: string;
  stdio?: "inherit" | "capture";
  input?: string;
  stdoutFile?: string;
};

export type RunResult = { code: number; stdout: string; stderr: string };

export type Runner = {
  run(command: string, args: string[], options?: RunOptions): Promise<RunResult>;
};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function realRunner(): Runner {
  return {
    run(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
      return new Promise<RunResult>((resolve) => {
        const inherit = options.stdio === "inherit";
        const outFile =
          options.stdoutFile === undefined ? null : createWriteStream(options.stdoutFile, { mode: 0o600 });
        let stdout = "";
        let stderr = "";
        let settled = false;

        const finish = (result: RunResult): void => {
          if (settled) return;
          settled = true;
          outFile?.end();
          resolve(result);
        };

        let child;
        try {
          child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env ?? process.env,
            stdio: inherit ? ["inherit", "inherit", "inherit"] : ["pipe", "pipe", "pipe"],
          });
        } catch (error) {
          finish({ code: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) });
          return;
        }

        if (!inherit) {
          child.stdout?.on("data", (chunk: Buffer) => {
            const text = chunk.toString("utf8");
            stdout += text;
            if (outFile !== null) outFile.write(chunk);
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
        }

        if (options.input !== undefined && child.stdin !== null) {
          child.stdin.write(options.input);
          child.stdin.end();
        } else {
          child.stdin?.end();
        }

        child.on("error", (error: unknown) => {
          const code = errorCode(error) === "ENOENT" ? 127 : 1;
          finish({ code, stdout, stderr });
        });
        child.on("close", (code: number | null) => {
          finish({ code: code ?? 1, stdout, stderr });
        });
      });
    },
  };
}
