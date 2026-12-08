import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const script = path.join(repoRoot, "scripts/check-effect-fetches.mjs");

async function check(tree: Record<string, string> | string) {
  const files = typeof tree === "string" ? { "screen.tsx": tree } : tree;
  const dir = await mkdtemp(path.join(tmpdir(), "check-effects-"));
  try {
    await Promise.all(Object.entries(files).map(([name, source]) => writeFile(path.join(dir, name), source)));
    return spawnSync(process.execPath, [script, path.join(dir, "screen.tsx")], { cwd: repoRoot, encoding: "utf8" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const artboardSource = `import { manageRequest } from "./auth-client.ts";
export const fetchPick = async (designId: string, frameId: string) => manageRequest(\`/api/\${designId}/\${frameId}\`);
`;

const artboardPreview = `import { fetchPick } from "./artboard-source.ts";
const loadPreview = async (designId: string, frameId: string) => fetchPick(designId, frameId);
export const artboardPreviews = { request: (key: string, designId: string, frameId: string) => loadPreview(designId, frameId) };
export const publishedArtboardPreviews = artboardPreviews;
export const previewScheduleOf = (applied: string | null, incoming: string | null) => (incoming ?? applied);
`;

const network = { "artboard-source.ts": artboardSource, "artboard-preview.ts": artboardPreview };

test("the dashboard has no fetch inside an effect", () => {
  const result = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no fetch inside useEffect in \d+ file\(s\)/);
});

test("a client read and a fetch inside an effect fail, including a nested timer", async () => {
  const direct = await check(`import { getSession } from "./auth-client.ts";
import { useEffect } from "react";
export function Screen() {
  useEffect(() => {
    void getSession();
  }, []);
  return null;
}
`);
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, /getSession\(\)/);

  const fetched = await check(`import { useEffect } from "react";
export function Screen() {
  useEffect(() => {
    void fetch("/api/artifacts");
  }, []);
  return null;
}
`);
  assert.equal(fetched.status, 1);
  assert.match(fetched.stderr, /fetch\(\)/);

  const nested = await check(`import { listShares } from "./auth-client.ts";
import { useEffect } from "react";
export function Screen({ id }: { id: string }) {
  useEffect(() => {
    const timer = setInterval(() => {
      void listShares(id);
    }, 1000);
    return () => clearInterval(timer);
  }, [id]);
  return null;
}
`);
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /listShares\(\)/);
});

test("a GET through a module that is not named after the client still fails", async () => {
  const result = await check({
    ...network,
    "screen.tsx": `import { useEffect } from "react";
import { fetchPick } from "./artboard-source.ts";
export function Screen({ designId, frameId }: { designId: string; frameId: string }) {
  useEffect(() => {
    void fetchPick(designId, frameId);
  }, [designId, frameId]);
  return null;
}
`,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /fetchPick\(\)/);
});

test("a POST inside an effect fails whatever the write verb is called", async () => {
  const result = await check(`import { useEffect } from "react";
import { updateFrame } from "./scene-client.ts";
export function Screen({ id }: { id: string }) {
  useEffect(() => {
    void updateFrame(id, { name: "Home" });
  }, [id]);
  return null;
}
`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /updateFrame\(\)/);
});

test("a request made through a cached wrapper inside an effect fails", async () => {
  const result = await check({
    ...network,
    "screen.tsx": `import { useEffect } from "react";
import { artboardPreviews, publishedArtboardPreviews } from "./artboard-preview.ts";
export function Screen({ key, designId, frameId, published }: { key: string; designId: string; frameId: string; published: boolean }) {
  const previews = published ? publishedArtboardPreviews : artboardPreviews;
  useEffect(() => {
    void previews.request(key, designId, frameId);
  }, [designId, frameId, key, previews]);
  return null;
}
`,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /previews\.request\(\)/);
});

test("a query and a pure helper inside an effect are allowed", async () => {
  const query = await check(`import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { getSession } from "./auth-client.ts";
export function Screen() {
  useQuery({ queryKey: ["session"], queryFn: () => getSession() });
  useEffect(() => {
    document.title = "Artiflow";
  }, []);
  return null;
}
`);
  assert.equal(query.status, 0, query.stderr);

  const pure = await check(`import { removeNode } from "./scene-geometry.ts";
import { useEffect } from "react";
export function Screen() {
  useEffect(() => {
    const onKey = () => removeNode(null, "n");
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
`);
  assert.equal(pure.status, 0, pure.stderr);

  const geometry = await check({
    "scene-geometry.ts": `export const removeNode = (scene: unknown, id: string) => id;\n`,
    "screen.tsx": `import { removeNode } from "./scene-geometry.ts";
import { useEffect } from "react";
export function Screen() {
  useEffect(() => {
    removeNode(null, "n");
  }, []);
  return null;
}
`,
  });
  assert.equal(geometry.status, 0, geometry.stderr);

  const helper = await check({
    ...network,
    "screen.tsx": `import { useEffect } from "react";
import { previewScheduleOf } from "./artboard-preview.ts";
export function Screen({ applied, incoming }: { applied: string | null; incoming: string | null }) {
  useEffect(() => {
    const next = previewScheduleOf(applied, incoming);
    if (next !== null) document.title = "Artiflow";
  }, [applied, incoming]);
  return null;
}
`,
  });
  assert.equal(helper.status, 0, helper.stderr);
});
