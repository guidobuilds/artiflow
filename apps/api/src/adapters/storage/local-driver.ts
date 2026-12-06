import { constants } from "node:fs";
import * as nodeFs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { fail, ok, type ObjectInfo, type Result, type StorageDriver, type StorageFailure } from "./driver.ts";

export const LOCAL_STORAGE_NAMESPACES: readonly string[] = ["artifacts", "assets", "staging"];

const INVALID_KEY = "storage_key_invalid";

export type LocalDriverIo = {
  mkdir: (target: string, options: { recursive: true; mode: number }) => Promise<unknown>;
  open: (target: string, flags: "wx" | "r", mode?: number) => Promise<FileHandle>;
  rename: (from: string, to: string) => Promise<void>;
  unlink: (target: string) => Promise<void>;
  stat: (target: string) => Promise<{ size: number; mtime: Date; isFile: () => boolean }>;
  readdir: (target: string) => Promise<{ name: string; isDirectory: () => boolean; isFile: () => boolean }[]>;
  chmod: (target: string, mode: number) => Promise<void>;
  access: (target: string, mode: number) => Promise<void>;
};

export const nodeLocalIo: LocalDriverIo = {
  mkdir: (target, options) => nodeFs.mkdir(target, options),
  open: (target, flags, mode) => nodeFs.open(target, flags, mode),
  rename: (from, to) => nodeFs.rename(from, to),
  unlink: (target) => nodeFs.unlink(target),
  stat: (target) => nodeFs.stat(target),
  readdir: (target) => nodeFs.readdir(target, { withFileTypes: true }),
  chmod: (target, mode) => nodeFs.chmod(target, mode),
  access: (target, mode) => nodeFs.access(target, mode),
};

const codeOf = (error: unknown): string | undefined => (error as { code?: string }).code;

const failureOf = (error: unknown): StorageFailure => {
  const code = codeOf(error);
  if (code === "ENOENT") return fail("not_found", "object_not_found");
  if (code === "ENOSPC" || code === "EDQUOT") return fail("too_large", "storage_device_out_of_space");
  if (code === "EACCES" || code === "EPERM") return fail("validation", "storage_permission_denied");
  return fail("conflict", "storage_request_failed");
};

const compareKeys = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

export class LocalDriver implements StorageDriver {
  private readonly root: string;
  private readonly io: LocalDriverIo;

  constructor(root: string, io: LocalDriverIo = nodeLocalIo) {
    if (!isAbsolute(root)) throw new Error("local_storage_root_must_be_absolute");
    this.root = resolve(root);
    this.io = io;
  }

  async put(key: string, bytes: Uint8Array, _contentType: string): Promise<Result<{ size: number }>> {
    const target = this.resolveKey(key);
    if (!target.ok) return target;
    const directory = dirname(target.value);
    const temp = join(directory, `.tmp-${randomUUID()}`);
    try {
      await this.io.mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await this.io.open(temp, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      await this.io.chmod(temp, 0o600);
      await this.io.rename(temp, target.value);
    } catch (error) {
      await this.discard(temp);
      return failureOf(error);
    }
    return ok({ size: bytes.length });
  }

  async get(key: string, maxBytes: number): Promise<Result<{ bytes: Uint8Array<ArrayBuffer>; size: number }>> {
    const target = this.resolveKey(key);
    if (!target.ok) return target;
    let handle: FileHandle;
    try {
      handle = await this.io.open(target.value, "r");
    } catch (error) {
      return failureOf(error);
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) return fail("conflict", "storage_request_failed");
      if (info.size > maxBytes) return fail("too_large", "stored_object_exceeds_read_cap");
      const buffer = Buffer.alloc(maxBytes + 1);
      const read = await handle.read(buffer, 0, maxBytes + 1, 0);
      if (read.bytesRead > maxBytes) return fail("too_large", "streamed_object_exceeds_read_cap");
      if (read.bytesRead === 0) return fail("conflict", "stored_object_is_empty");
      return ok({ bytes: Uint8Array.from(buffer.subarray(0, read.bytesRead)), size: read.bytesRead });
    } catch (error) {
      return failureOf(error);
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  async head(key: string): Promise<Result<{ size: number }>> {
    const target = this.resolveKey(key);
    if (!target.ok) return target;
    try {
      const info = await this.io.stat(target.value);
      if (!info.isFile()) return fail("conflict", "storage_request_failed");
      return ok({ size: info.size });
    } catch (error) {
      return failureOf(error);
    }
  }

  async delete(key: string): Promise<Result<void>> {
    const target = this.resolveKey(key);
    if (!target.ok) return target;
    try {
      await this.io.unlink(target.value);
      return ok(undefined);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return ok(undefined);
      return failureOf(error);
    }
  }

  async list(
    prefix: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<Result<{ objects: ObjectInfo[]; nextCursor?: string }>> {
    const base = this.resolvePrefix(prefix);
    if (!base.ok) return base;
    const pageSize = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 1000) : 1000;
    const found: string[] = [];
    const walked = await this.walk(base.value, found);
    if (!walked.ok) return walked;
    const matched = found.filter((key) => key.startsWith(prefix)).sort(compareKeys);
    const remaining = cursor === undefined ? matched : matched.filter((key) => key > cursor);
    const page = remaining.slice(0, pageSize);
    const objects: ObjectInfo[] = [];
    for (const key of page) {
      const target = this.resolveKey(key);
      if (!target.ok) continue;
      try {
        const info = await this.io.stat(target.value);
        objects.push({ key, size: info.size, lastModified: info.mtime });
      } catch (error) {
        return failureOf(error);
      }
    }
    return ok({ objects, nextCursor: remaining.length > page.length ? page[page.length - 1] : undefined });
  }

  async health(): Promise<void> {
    await this.io.mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.io.access(this.root, constants.R_OK | constants.W_OK);
  }

  close(): void {
    return undefined;
  }

  private async walk(directory: string, found: string[]): Promise<Result<void>> {
    let entries: { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
    try {
      entries = await this.io.readdir(directory);
    } catch (error) {
      if (codeOf(error) === "ENOENT") return ok(undefined);
      return failureOf(error);
    }
    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        const nested = await this.walk(full, found);
        if (!nested.ok) return nested;
        continue;
      }
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      found.push(relative(this.root, full).split(sep).join("/"));
    }
    return ok(undefined);
  }

  private async discard(target: string): Promise<void> {
    try {
      await this.io.unlink(target);
    } catch {
      return undefined;
    }
  }

  private resolveKey(key: string): Result<string> {
    const segments = key.split("/");
    if (key.length === 0 || isAbsolute(key) || key.includes("\\") || key.includes("\0")) {
      return fail("validation", INVALID_KEY);
    }
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return fail("validation", INVALID_KEY);
    }
    if (!LOCAL_STORAGE_NAMESPACES.includes(segments[0] ?? "")) return fail("validation", INVALID_KEY);
    const target = resolve(this.root, key);
    if (!target.startsWith(`${this.root}${sep}`)) return fail("validation", INVALID_KEY);
    return ok(target);
  }

  private resolvePrefix(prefix: string): Result<string> {
    if (prefix.length === 0) return ok(this.root);
    return this.resolveKey(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
  }
}
