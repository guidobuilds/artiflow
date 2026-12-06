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

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
        let childDone = false;
        let childCode = 1;
        let streamDone = outFile === null;

        const finish = (result: RunResult): void => {
          if (settled) return;
          settled = true;
          resolve(result);
        };

        const maybeFinish = (): void => {
          if (settled || !childDone || !streamDone) return;
          finish({ code: childCode, stdout, stderr });
        };

        const failFile = (error: unknown): void => {
          outFile?.destroy();
          finish({ code: 1, stdout: "", stderr: errorText(error) });
        };

        if (outFile !== null) {
          outFile.on("error", failFile);
          const settledStream = (): void => {
            streamDone = true;
            maybeFinish();
          };
          outFile.on("finish", settledStream);
          outFile.on("close", settledStream);
        }

        let child;
        try {
          child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env ?? process.env,
            stdio: inherit ? ["inherit", "inherit", "inherit"] : ["pipe", "pipe", "pipe"],
          });
        } catch {
          childDone = true;
          childCode = 127;
          outFile?.end();
          maybeFinish();
          return;
        }

        if (!inherit) {
          child.stdout?.on("data", (chunk: Buffer) => {
            if (outFile === null) {
              stdout += chunk.toString("utf8");
              return;
            }
            try {
              if (!outFile.write(chunk)) child.stdout?.pause();
            } catch (error) {
              failFile(error);
            }
          });
          if (outFile !== null) outFile.on("drain", () => child.stdout?.resume());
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
          childDone = true;
          childCode = errorCode(error) === "ENOENT" ? 127 : 1;
          outFile?.end();
          maybeFinish();
        });
        child.on("close", (code: number | null) => {
          childDone = true;
          childCode = code ?? 1;
          outFile?.end();
          maybeFinish();
        });
      });
    },
  };
}
