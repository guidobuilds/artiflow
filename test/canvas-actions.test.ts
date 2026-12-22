import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { canvasActionsOf } from "../apps/dashboard/src/canvas/canvas-actions.ts";
import { getArtifactDetail } from "../apps/dashboard/src/lib/editor-api.ts";
import { canvasEditorSource } from "./helpers/canvas-source.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; init: RequestInit };

const useFetch = (reply: (call: Call) => Response): Call[] => {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const call: Call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return calls;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const OPENED = "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50";

const detailBody = (capabilities?: unknown): Record<string, unknown> => ({
  id: OPENED,
  title: "Landing page",
  kind: "canvas",
  createdAt: "2026-10-19T08:30:00.000Z",
  updatedAt: "2026-10-19T09:00:00.000Z",
  observedSizeBytes: 1536,
  revision: {
    id: "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
    revisionNumber: 3,
    sha256: "a".repeat(64),
    sizeBytes: 1536,
  },
  ...(capabilities === undefined ? {} : { capabilities }),
});

const actionsOfAnswer = async (answer: () => Response) => {
  useFetch(answer);
  const detail = await getArtifactDetail(OPENED);
  return canvasActionsOf(detail.ok ? detail.value.capabilities : null);
};

test("A1 an own design outside the first page of the library keeps Share and Delete", async () => {
  const page = canvasEditorSource();
  const calls = useFetch(() => json(detailBody({ share: true, delete: true })));
  const detail = await getArtifactDetail(OPENED);
  assert.equal(detail.ok, true, "the detail of the open design is read");
  assert.deepEqual(canvasActionsOf(detail.ok ? detail.value.capabilities : null), { share: true, delete: true });
  assert.deepEqual(
    calls.map((call) => call.url),
    [`/api/artifacts/${OPENED}`],
    "the canvas asks the design itself and no owned library listing decides its actions",
  );
  assert.doesNotMatch(page, /libraryOwnedQuery/, "the canvas no longer downloads the last hundred owned artifacts");
  assert.doesNotMatch(page, /library\.data/, "no listing answers whether this design can be shared or deleted");
  assert.match(
    page,
    /const capabilities = detail\.data\?\.ok === true \? \(detail\.data\.value\.capabilities \?\? null\) : null;/,
    "the capabilities come from the design's own detail",
  );
  assert.match(page, /<CanvasWorkspace[\s\S]*canDelete=\{actions\.delete\}/);
  assert.match(page, /<CanvasWorkspace[\s\S]*topControls=\{topControls\}/);
});

test("A2 a reader of the same design is offered neither Share nor Delete", async () => {
  assert.deepEqual(await actionsOfAnswer(() => json(detailBody({ share: false, delete: false }))), {
    share: false,
    delete: false,
  });
});

test("A3 a design whose capability could not be determined shows no action", async () => {
  const answers: Array<[string, () => Response]> = [
    ["the detail carries no capabilities", () => json(detailBody())],
    ["the capabilities are not booleans", () => json(detailBody({ share: "yes", delete: 1 }))],
    ["the capabilities are null", () => json(detailBody(null))],
    ["the detail is refused", () => json({ error: "not_found" }, 404)],
    [
      "the detail is unreadable",
      () => new Response("<html>", { status: 200, headers: { "content-type": "application/json" } }),
    ],
  ];
  for (const [label, answer] of answers)
    assert.deepEqual(await actionsOfAnswer(answer), { share: false, delete: false }, label);
});

test("A4 the shared top bar offers each action on its own capability, plus the access mode for Delete", () => {
  const topbar = source("../apps/dashboard/src/canvas/chrome/TopBar.tsx");
  const menu = source("../apps/dashboard/src/components/chrome/artifact-menu.tsx");
  const bar = source("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx");
  assert.match(topbar, /<ArtifactTopBar\b/, "the canvas uses the shared artifact bar");
  assert.match(topbar, /titleId="editor-title"/, "the shared bar keeps the editor title label");
  assert.match(topbar, /kind="canvas"/);
  assert.match(topbar, /controls=\{controls\}/, "the bar reads the shared control table");
  assert.match(topbar, /canDelete=\{canDelete\}/, "Delete follows its own capability");
  assert.match(bar, /controls\.share\.kind === "absent"/, "Share follows its control");
  assert.match(bar, /blockedReasonOf\(controls\.share\)/, "a blocked Share carries its reason");
  assert.match(menu, /controls\.rename/, "Rename follows its control");
  assert.match(menu, /controls\.delete/, "Delete follows its control");
  assert.match(menu, /canDelete && remove\.kind !== "absent"/, "a reader mode never offers Delete");
  assert.match(menu, /onSelect=\{onReload\}/, "Reload only appears with its handler");
  assert.match(menu, /Open in viewer\b|extraMenu/, "the menu keeps its extra entries");
  assert.match(topbar, /Open in viewer/, "the design menu still offers Open in viewer");
  assert.doesNotMatch(topbar, /owned/, "no ownership flag survives beside the capabilities");
  assert.equal(
    /className="artifact-action-button"[^\n]*\n\s*Share\n/.test(topbar),
    false,
    "Share no longer sits loose in the bar; its button lives in the shared bar",
  );
  for (const item of ["Open in viewer", "Reload", "Delete"])
    assert.equal(topbar.includes(item) || menu.includes(item), true, `the design menu still offers ${item}`);
});
