import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { DOC_V2_CURRENT_VERSION, docV2PinOptionsOf } from "../apps/dashboard/src/doc-v2/doc-v2-pin-options.ts";
import {
  forgetRevealedLinkUrl,
  rememberRevealedLinkUrl,
  revealedLinkUrlOf,
} from "../apps/dashboard/src/share-link-memory.ts";
import { markdownViewerPage } from "../apps/api/src/viewer/views/markdown.ts";

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("Docs v2 pin options list the current version and named versions only once", () => {
  const options = docV2PinOptionsOf(
    [
      {
        type: "version",
        versionId: "version-1",
        kind: "named",
        name: "Enviado al cliente",
        createdAt: "2026-12-21T05:00:00.000Z",
      },
      {
        type: "version",
        versionId: "version-1",
        kind: "named",
        name: "Enviado al cliente",
        createdAt: "2026-12-21T05:00:00.000Z",
      },
      {
        type: "version",
        versionId: "automatic-1",
        kind: "automatic",
        name: null,
        createdAt: "2026-12-21T05:01:00.000Z",
      },
    ],
    (iso) => iso.slice(0, 10),
  );
  assert.deepEqual(options, [
    { value: DOC_V2_CURRENT_VERSION, label: "Current version · latest saved content" },
    { value: "version-1", label: "Named version: Enviado al cliente · 2026-12-21" },
  ]);
});

test("the browser remembers a revealed public link address across the share dialog session only", () => {
  const store = new Map<string, string>();
  const previous = (globalThis as { sessionStorage?: unknown }).sessionStorage;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  };
  try {
    assert.equal(revealedLinkUrlOf("artifact-1", "link-1"), null);
    rememberRevealedLinkUrl("artifact-1", "link-1", "http://127.0.0.1:5173/share/token");
    assert.equal(revealedLinkUrlOf("artifact-1", "link-1"), "http://127.0.0.1:5173/share/token");
    forgetRevealedLinkUrl("artifact-1", "link-1");
    assert.equal(revealedLinkUrlOf("artifact-1", "link-1"), null);
  } finally {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = previous;
  }
});

test("a recipient page renders the Download menu only when the delivery allows downloads", () => {
  const base = {
    chrome: "anonymous" as const,
    refresh: { plan: { kind: "none" as const }, revisionNumber: 1, sha256: "a".repeat(64) },
    shell: {
      kind: "markdown" as const,
      title: "Doc",
      revisionNumber: 1,
      comments: false,
      openThreads: 0,
      scene: null,
      playing: false,
    },
    delivery: {
      downloads: [
        { label: "Markdown (.md)", href: "/share/token/export?format=markdown&tab=main" },
        { label: "HTML (.html)", href: "/share/token/export?format=html&tab=main" },
        { label: "Plain text (.txt)", href: "/share/token/export?format=text&tab=main" },
        { label: "Word (.docx)", href: "/share/token/export?format=docx&tab=main" },
        { label: "PDF (.pdf)", href: "/share/token/export?format=pdf&tab=main" },
      ],
    },
  };
  const withDownloads = markdownViewerPage(
    "<p>Body</p>",
    base.chrome,
    base.refresh,
    undefined,
    undefined,
    base.shell,
    base.delivery,
  ).html;
  for (const label of [
    "Download",
    "Markdown (.md)",
    "HTML (.html)",
    "Plain text (.txt)",
    "Word (.docx)",
    "PDF (.pdf)",
  ]) {
    assert.equal(withDownloads.includes(label), true, `the recipient sees ${label}`);
  }
  assert.match(withDownloads, /aria-label="Download formats"/);
  const withoutDownloads = markdownViewerPage(
    "<p>Body</p>",
    base.chrome,
    base.refresh,
    undefined,
    undefined,
    base.shell,
    {},
  ).html;
  assert.equal(withoutDownloads.includes("share-downloads"), false);
});

test("the Docs v2 editor offers Publish and the share dialog wires named versions and snapshots", () => {
  const header = source("../apps/dashboard/src/doc-v2/doc-v2-editor-ui.tsx");
  const page = source("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  const share = source("../apps/dashboard/src/ShareModal.tsx");
  assert.match(header, /label="Publish"/);
  assert.match(page, /publishDocV2Tab\(artifactId, tabId\)/);
  assert.match(page, /Published version \$\{result\.revisionNumber\}\./);
  assert.match(share, /docV2PinOptionsOf\(docV2HistoryEntries, dayOf\)/);
  assert.match(share, /snapshotDocV2PinnedVersion\(artifactId/);
  assert.match(share, /docv2Version/);
  assert.match(share, /rememberRevealedLinkUrl\(artifactId, result\.value\.linkId, result\.value\.url\)/);
});
