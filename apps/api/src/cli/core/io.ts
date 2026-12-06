import { readSync } from "node:fs";

export type Io = {
  stdout(line: string): void;
  stderr(line: string): void;
  readLine(): Promise<string | null>;
  env: Record<string, string | undefined>;
  cwd: string;
  now(): Date;
};

function readLineSync(): string | null {
  const buffer = Buffer.alloc(1024);
  const chunks: Buffer[] = [];
  for (;;) {
    let read = 0;
    try {
      read = readSync(0, buffer, 0, buffer.length, null);
    } catch {
      break;
    }
    if (read <= 0) break;
    const chunk = buffer.subarray(0, read);
    chunks.push(Buffer.from(chunk));
    if (chunk.includes(10)) break;
  }
  const [line] = Buffer.concat(chunks).toString("utf8").split("\n");
  return line === undefined || line.trim() === "" ? null : line.trim();
}

export function realIo(): Io {
  return {
    stdout(line: string): void {
      process.stdout.write(`${line}\n`);
    },
    stderr(line: string): void {
      process.stderr.write(`${line}\n`);
    },
    async readLine(): Promise<string | null> {
      return readLineSync();
    },
    env: process.env,
    cwd: process.cwd(),
    now(): Date {
      return new Date();
    },
  };
}
