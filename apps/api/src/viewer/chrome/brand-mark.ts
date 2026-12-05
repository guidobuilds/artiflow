import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const BRAND_MARK_PATH = join(here, "../../../../../brand/mark.svg");

const readMark = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const mark = readMark(BRAND_MARK_PATH);

export const BRAND_MARK = mark;

export const BRAND_MARK_ETAG = mark === null ? "" : `"${createHash("sha256").update(mark).digest("hex").slice(0, 16)}"`;

if (mark === null) console.error(`[viewer] no brand mark at ${BRAND_MARK_PATH}; pages ship without a favicon`);
