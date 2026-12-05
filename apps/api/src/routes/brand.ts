import { Hono } from "hono";

import { BRAND_MARK, BRAND_MARK_ETAG } from "../viewer/chrome/brand-mark.ts";
import { FAVICON_PATH } from "../viewer/chrome/theme.ts";

const ICON_HEADERS = {
  "content-type": "image/svg+xml",
  "cache-control": "public, max-age=0, must-revalidate",
  etag: BRAND_MARK_ETAG,
  "x-content-type-options": "nosniff",
};

const withoutWeakness = (value: string): string => (value.startsWith("W/") ? value.slice(2) : value);

const alreadyHeld = (header: string | undefined): boolean => {
  if (header === undefined) return false;
  const candidates = header.split(",").map((value) => withoutWeakness(value.trim()));
  return candidates.includes("*") || candidates.includes(BRAND_MARK_ETAG);
};

export function createBrandApp() {
  const app = new Hono();

  app.get(FAVICON_PATH, (c) => {
    if (BRAND_MARK === null) return c.text("not found", 404);
    if (alreadyHeld(c.req.header("if-none-match"))) return c.body(null, 304, ICON_HEADERS);
    return c.body(BRAND_MARK, 200, ICON_HEADERS);
  });

  return app;
}
