import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { ArtifactKind } from "@artiflow/domain/kinds";
import { groupVersions, versionTimeLabel } from "../apps/dashboard/src/revisions/version-groups.ts";
import {
  listRevisions,
  restoreErrorMessage,
  restoreRevision,
  type Version,
} from "../apps/dashboard/src/revisions/revisions-api.ts";
import {
  chooseCompareFrame,
  compareActive,
  compareFrameOrder,
  compareStepOf,
} from "../apps/dashboard/src/revisions/version-compare-model.ts";
import { v2Scene } from "./scene-fixtures.ts";
import type { PublishedScene } from "../apps/dashboard/src/canvas/scene-api.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let panelModule: Record<string, unknown>;
let compareModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let deckModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/revisions/version-history-panel.tsx");
  compareModule = await server.ssrLoadModule("/src/revisions/version-compare.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  deckModule = await server.ssrLoadModule("/src/deck/DeckStage.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const VersionHistoryPanel = panelModule.VersionHistoryPanel as ComponentType<Record<string, unknown>>;
const VersionCompareStage = compareModule.VersionCompareStage as ComponentType<Record<string, unknown>>;
const DeckSlide = deckModule.DeckSlide as ComponentType<Record<string, unknown>>;
const quietGestures = deckModule.quietGestures as (dragged: { current: boolean }) => {
  noteEdit: string | null;
};
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const version = (id: string, number: number, createdAt: string): Version => ({ id, number, createdAt });

const controlsFor = (access: ArtifactAccess, kind: ArtifactKind) =>
  artifactControlsOf({
    access,
    artifact: kind,
    entry: "app",
    phase: "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });

const renderPanel = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionHistoryPanel, {
        versions: [],
        status: "ready",
        currentId: null,
        viewingId: null,
        controls: controlsFor("owner", "markdown"),
        restoringId: null,
        onView: () => {},
        onCompare: () => {},
        onRestore: () => {},
        onRetry: () => {},
        onClose: () => {},
        ...patch,
      }),
    ),
  );

test("the single versions client lists newest first and restores with the optional tab", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const body =
      init.method === "POST"
        ? { revisionId: "r2", revisionNumber: 3, seq: 4 }
        : {
            revisions: [
              { id: "r1", revisionNumber: 1, createdAt: "2026-01-01T09:00:00.000Z" },
              { id: "r2", revisionNumber: 2, createdAt: "2026-01-02T09:00:00.000Z" },
            ],
          };
    return Response.json(body);
  }) as typeof fetch;
  try {
    const listed = await listRevisions("a b");
    assert.deepEqual(listed, {
      ok: true,
      value: [
        { id: "r2", number: 2, createdAt: "2026-01-02T09:00:00.000Z" },
        { id: "r1", number: 1, createdAt: "2026-01-01T09:00:00.000Z" },
      ],
    });
    const restored = await restoreRevision({
      artifactId: "a b",
      revisionId: "r1",
      expectedRevisionId: "r2",
      tabId: "notes",
    });
    assert.deepEqual(restored, { ok: true, value: { revisionId: "r2", revisionNumber: 3, seq: 4 } });
    assert.deepEqual(
      calls.map(({ url, init }) => [url, init.method]),
      [
        ["/api/artifacts/a%20b/revisions", "GET"],
        ["/api/artifacts/a%20b/revisions/r1/restore", "POST"],
      ],
    );
    assert.deepEqual(JSON.parse(String(calls[1]?.init.body)), { expectedRevisionId: "r2", tabId: "notes" });
    const noGuard = await restoreRevision({ artifactId: "a", revisionId: "r1", expectedRevisionId: null });
    assert.equal(noGuard.ok, true);
    assert.deepEqual(JSON.parse(String(calls[2]?.init.body)), {}, "a null guard sends no guard field");
  } finally {
    globalThis.fetch = original;
  }
});

test("versions group by neighbour time with 30 minutes separating and an invalid date isolated", () => {
  const at = (minutes: number, id: string, second = 0) =>
    version(id, minutes, new Date(Date.UTC(2026, 0, 1, 12, minutes, second)).toISOString());
  const same = groupVersions([at(30, "a"), at(0, "b", 1)]);
  assert.equal(same.length, 1, "29 minutes 59 seconds stays in one group");
  assert.deepEqual(
    same[0]?.map((entry) => entry.id),
    ["a", "b"],
  );
  const split = groupVersions([at(30, "a"), at(0, "b")]);
  assert.equal(split.length, 2, "exactly 30 minutes separates");
  const chain = groupVersions([at(0, "new"), at(25, "mid"), at(50, "old")]);
  assert.equal(chain.length, 1, "the distance is between neighbours, not to the first of the group");
  assert.deepEqual(
    chain[0]?.map((entry) => entry.id),
    ["old", "mid", "new"],
  );
  assert.deepEqual(
    groupVersions([at(0, "only")]).map((group) => group.length),
    [1],
  );
  const invalid = groupVersions([
    at(0, "valid-new"),
    version("invalid-a", 2, "not a date"),
    version("invalid-b", 1, "also not a date"),
    at(45, "valid-old"),
  ]);
  assert.deepEqual(
    invalid.map((group) => group.map((entry) => entry.id)),
    [["valid-old"], ["valid-new"], ["invalid-a"], ["invalid-b"]],
    "an invalid date starts its own group and no version is lost",
  );
  const shuffled = groupVersions([
    version("old", 1, "2026-01-01T10:00:00.000Z"),
    version("new", 2, "2026-01-01T11:00:00.000Z"),
  ]);
  assert.deepEqual(
    shuffled.flat().map((entry) => entry.id),
    ["new", "old"],
    "groups come back newest first without losing a version",
  );
});

test("the time label reads today, yesterday, this year, another year and invalid dates", () => {
  const now = new Date(2026, 5, 15, 18, 0, 0).getTime();
  assert.equal(versionTimeLabel(new Date(2026, 5, 15, 16, 43).toISOString(), now), "Today, 16:43");
  assert.equal(versionTimeLabel(new Date(2026, 5, 14, 9, 5).toISOString(), now), "Yesterday, 09:05");
  assert.equal(versionTimeLabel(new Date(2026, 11, 3, 16, 12).toISOString(), now), "Dec 3, 16:12");
  assert.equal(versionTimeLabel(new Date(2025, 11, 3, 16, 12).toISOString(), now), "Dec 3, 2025, 16:12");
  assert.equal(versionTimeLabel("not a date", now), "");
});

test("the comparator chooses the requested frame or the first old frame and orders current then old-only", () => {
  const oldFrames = [{ id: "a" }, { id: "old-only" }, { id: "shared" }];
  const currentFrames = [{ id: "shared" }, { id: "new-only" }];
  assert.deepEqual(chooseCompareFrame({ requested: "shared", oldFrames, currentFrames }), {
    id: "shared",
    inOld: true,
    inCurrent: true,
  });
  assert.deepEqual(chooseCompareFrame({ requested: "new-only", oldFrames, currentFrames }), {
    id: "new-only",
    inOld: false,
    inCurrent: true,
  });
  assert.deepEqual(chooseCompareFrame({ requested: null, oldFrames, currentFrames }), {
    id: "a",
    inOld: true,
    inCurrent: false,
  });
  assert.deepEqual(
    chooseCompareFrame({ requested: "nowhere", oldFrames, currentFrames }),
    { id: "a", inOld: true, inCurrent: false },
    "an artboard in neither version falls back to the first old one",
  );
  assert.equal(compareActive("old", "new"), true);
  assert.equal(compareActive("old", null), false);
  assert.equal(compareActive(null, "new"), false);
  assert.equal(compareActive(undefined, undefined), false);

  const order = compareFrameOrder({ oldFrames, currentFrames });
  assert.deepEqual(order, ["shared", "new-only", "a", "old-only"]);
  assert.equal(compareStepOf(order, "shared", 1), "new-only");
  assert.equal(compareStepOf(order, "old-only", 1), null);
  assert.equal(compareStepOf(order, "shared", -1), null);
});

test("restore errors keep the document and design wording", () => {
  assert.match(restoreErrorMessage("concurrent_edit", "document"), /This document changed since you opened it/);
  assert.match(restoreErrorMessage("concurrent_edit", "design"), /Someone published while you were deciding/);
  assert.match(restoreErrorMessage("restore_pending_changes", "document"), /This document has edits/);
  assert.match(restoreErrorMessage("restore_pending_changes", "design"), /This design has unpublished draft changes/);
  assert.equal(
    restoreErrorMessage("revision_not_found", "document"),
    "That version is not in this artifact's history.",
  );
  assert.equal(restoreErrorMessage("wrong_kind", "design"), "Could not restore that version.");
});

test("the panel renders every role and kind through the shared controls table", () => {
  const versions = [
    version("v2", 2, new Date(2026, 0, 2, 16, 43).toISOString()),
    version("v1", 1, new Date(2026, 0, 2, 16, 12).toISOString()),
  ];
  const roles: readonly ArtifactAccess[] = ["owner", "editor", "commenter", "reader"];
  const kinds: readonly ArtifactKind[] = ["markdown", "canvas", "html", "deck"];
  for (const role of roles) {
    for (const kind of kinds) {
      const html = renderPanel({
        versions,
        status: "ready",
        currentId: "v2",
        viewingId: "v2",
        controls: controlsFor(role, kind),
      });
      const editable = role === "owner" || role === "editor";
      assert.match(html, /aria-label="View version 1"/, `${role}/${kind} can view`);
      assert.equal(
        html.includes('aria-label="Compare version 1 with the current one"'),
        kind === "canvas" || kind === "deck",
        `${role}/${kind} compare follows the kind`,
      );
      assert.equal(
        html.includes('aria-label="Restore version 1"'),
        editable && kind !== "html",
        `${role}/${kind} restore`,
      );
      assert.equal((html.match(/aria-current="true"/g) ?? []).length, 1, `${role}/${kind} marks the version on screen`);
    }
  }
});

test("the panel renders its loading, loading again, error, one version, notice and note states", () => {
  const loading = renderPanel({ status: "loading" });
  assert.equal((loading.match(/data-comment-skeleton/g) ?? []).length, 2);
  const again = renderPanel({
    versions: [version("v1", 1, new Date(2026, 0, 1, 12, 0).toISOString())],
    status: "loading",
    currentId: "v1",
  });
  assert.equal(again.includes("data-comment-skeleton"), false, "loading again keeps the list");
  assert.match(again, /v1/);
  const failed = renderPanel({ status: "error" });
  assert.match(failed, /Could not load version history\./);
  assert.match(failed, />Retry</);
  const single = renderPanel({
    versions: [version("v1", 1, new Date(2026, 0, 1, 12, 0).toISOString())],
    status: "ready",
    currentId: "v1",
  });
  assert.match(single, /Current version/);
  assert.equal(single.includes("earlier version"), false);
  const noted = renderPanel({
    versions: [version("v1", 1, new Date(2026, 0, 1, 12, 0).toISOString())],
    status: "ready",
    currentId: "v1",
    note: "A version holds the whole document, so its tabs are not shown.",
    notice: "This document changed since you opened it.",
  });
  assert.match(noted, /A version holds the whole document, so its tabs are not shown\./);
  assert.match(noted, /role="alert"[^>]*>This document changed since you opened it\./);
  assert.equal(noted.includes("Restoring creates a new version"), false);
});

test("a group starts closed unless it holds an earlier version on screen and opens and closes", () => {
  const versions = [
    version("v4", 4, new Date(2026, 0, 1, 16, 30).toISOString()),
    version("v3", 3, new Date(2026, 0, 1, 16, 15).toISOString()),
    version("v2", 2, new Date(2026, 0, 1, 16, 0).toISOString()),
    version("v1", 1, new Date(2026, 0, 1, 10, 0).toISOString()),
  ];
  const closed = renderPanel({ versions, currentId: "v4", viewingId: null, controls: controlsFor("owner", "canvas") });
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, />Show 2 earlier versions</);
  assert.equal(closed.includes('aria-label="View version 3"'), false, "closed group shows only its newest card");
  const opened = renderPanel({ versions, currentId: "v4", viewingId: "v3", controls: controlsFor("owner", "canvas") });
  assert.match(opened, /aria-expanded="true"/);
  assert.match(opened, />Hide 2 earlier versions</);
  assert.match(opened, /aria-label="View version 2"/, "the group containing the version on screen starts open");
  assert.match(opened, /data-current="|aria-current="true"/);
  const singular = renderPanel({
    versions: [
      version("v2", 2, new Date(2026, 0, 1, 16, 30).toISOString()),
      version("v1", 1, new Date(2026, 0, 1, 16, 29).toISOString()),
    ],
    currentId: "v2",
  });
  assert.match(singular, />Show 1 earlier version</);
});

test("the panel takes an explicit restore block, compares from the on-screen card and measures the current card", () => {
  const versions = [
    version("v2", 2, new Date(2026, 0, 2, 16, 43).toISOString()),
    version("v1", 1, new Date(2026, 0, 2, 16, 12).toISOString()),
  ];
  const comparing = renderPanel({
    versions,
    currentId: "v2",
    viewingId: "v1",
    controls: controlsFor("owner", "canvas"),
    comparing: true,
  });
  assert.match(comparing, /aria-label="View version 1"/, "comparing offers View on the on-screen version");
  assert.equal(
    comparing.includes('aria-label="Compare version 1 with the current one"'),
    false,
    "comparing hides Compare on the on-screen version",
  );
  const normal = renderPanel({
    versions,
    currentId: "v2",
    viewingId: "v1",
    controls: controlsFor("owner", "canvas"),
  });
  assert.match(normal, /aria-label="Compare version 1 with the current one"/);
  assert.equal(normal.includes('aria-label="View version 1"'), false);

  const reloadBlocked = renderPanel({
    versions,
    currentId: "v2",
    viewingId: "v2",
    controls: controlsFor("owner", "markdown"),
    restoreBlockedReason: "Reload the page first",
  });
  const restoreTag = reloadBlocked.match(/<button[^>]*aria-label="Restore version 1"[^>]*>/)?.[0] ?? "";
  assert.match(restoreTag, /aria-disabled="true"/, "an explicit block disables Restore");
  const busyBlocked = renderPanel({
    versions,
    currentId: "v2",
    viewingId: "v2",
    controls: controlsFor("owner", "markdown"),
    restoreBlockedReason: "One moment",
  });
  assert.match(
    busyBlocked.match(/<button[^>]*aria-label="Restore version 1"[^>]*>/)?.[0] ?? "",
    /aria-disabled="true"/,
  );
  const currentLine = reloadBlocked.match(/<p class="([^"]+)"[^>]*>Current version<\/p>/)?.[1] ?? "";
  assert.match(currentLine, /\bmt-1\b/);
  assert.equal(currentLine.includes("mt-1.5"), false, "the current version second line has 4px above");
});

test("a DeckSlide renders without a note edit layer", () => {
  const scene = v2Scene([
    {
      id: "slide",
      name: "Slide",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: "n1", type: "text", x: 0, y: 0, w: 120, h: 40, text: "A note" }],
    },
  ]);
  const html = renderToStaticMarkup(
    createElement(DeckSlide, {
      scene,
      frame: scene.frames[0],
      designId: "a",
      systemSignature: "sig",
    }),
  );
  assert.match(html, /aria-label="Slide"/);
  assert.equal(html.includes("Note text"), false);
  assert.equal(html.includes("<textarea"), false);
  const gestures = quietGestures({ current: false });
  assert.equal(gestures.noteEdit, null, "a quiet slide never starts with an edited note");
});

test("restore buttons are grey while a restore runs and the card measures and titles are present", () => {
  const versions = [
    version("v2", 2, new Date(2026, 0, 2, 16, 43).toISOString()),
    version("v1", 1, new Date(2026, 0, 2, 16, 12).toISOString()),
  ];
  const html = renderPanel({
    versions,
    status: "ready",
    currentId: "v2",
    viewingId: "v2",
    controls: controlsFor("owner", "canvas"),
    restoringId: "v1",
  });
  assert.match(html, />v2</);
  assert.ok(html.includes(`dateTime="${versions[1]!.createdAt}"`));
  assert.match(html, /title="[^"]+"/, "the time carries a full date in its title");
  assert.match(
    html,
    /aria-label="Restore version 1"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Restore version 1"/,
  );
  const source = readFileSync(
    new URL("../apps/dashboard/src/revisions/version-history-panel.tsx", import.meta.url),
    "utf8",
  );
  for (const tooltip of ["View this version", "Compare with the current one", "Restore this version", "One moment"]) {
    assert.ok(source.includes(tooltip), `the panel declares ${tooltip}`);
  }
});

const oldScene = v2Scene(
  [
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: "r1", type: "rect", x: 0, y: 0, w: 100, h: 100, fill: "#ffffff" }],
    },
    { id: "old-only", name: "Old only", x: 420, y: 0, w: 400, h: 300, nodes: [] },
  ],
  {},
);
const currentScene = v2Scene(
  [
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: "r2", type: "rect", x: 0, y: 0, w: 100, h: 100, fill: "#ffffff" }],
    },
    { id: "new-only", name: "New only", x: 420, y: 0, w: 400, h: 300, nodes: [] },
  ],
  {},
);
const published = (scene: ReturnType<typeof v2Scene>, revisionId: string, revisionNumber: number): PublishedScene => ({
  artifactId: "a",
  revisionId,
  revisionNumber,
  access: "view",
  scene,
});
const versionsForCompare = [
  version("old", 1, new Date(2026, 0, 2, 16, 12).toISOString()),
  version("new", 2, new Date(2026, 0, 2, 16, 43).toISOString()),
];

test("the comparison renders both sides, loading, one missing and one version only", () => {
  const base = {
    artifactId: "a",
    kind: "canvas",
    revisionId: "old",
    compareId: "new",
    frame: "home",
    versions: versionsForCompare,
    currentVersionId: "new",
  };
  const both = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        oldSide: { kind: "ready", scene: published(oldScene, "old", 1) },
        currentSide: { kind: "ready", scene: published(currentScene, "new", 2) },
      }),
    ),
  );
  assert.match(both, /v1, Today|v1, [A-Z][a-z]+ \d+/);
  assert.match(both, /v2, current/);
  assert.equal((both.match(/aspect-\[16\/11\]/g) ?? []).length, 2);
  assert.equal((both.match(/aria-label="Previous"/g) ?? []).length, 1);
  assert.equal((both.match(/aria-label="Next"/g) ?? []).length, 1);
  assert.match(both, /1 of 3/);
  for (const direction of ["Previous", "Next"]) {
    const tag = both.match(new RegExp(`<button[^>]*aria-label="${direction}"[^>]*>`))?.[0] ?? "";
    assert.match(tag, /@max-\[681px\]:h-11/, `${direction} grows to 44px high on narrow screens`);
    assert.match(tag, /@max-\[681px\]:min-w-11/, `${direction} grows to 44px wide on narrow screens`);
  }

  const missing = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        frame: "new-only",
        oldSide: { kind: "ready", scene: published(oldScene, "old", 1) },
        currentSide: { kind: "ready", scene: published(currentScene, "new", 2) },
      }),
    ),
  );
  assert.match(missing, /This artboard isn&#x27;t in v1/);
  const nowhere = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        frame: "nowhere",
        oldSide: { kind: "ready", scene: published(oldScene, "old", 1) },
        currentSide: { kind: "ready", scene: published(currentScene, "new", 2) },
      }),
    ),
  );
  assert.match(nowhere, /1 of 3/, "an unknown requested artboard uses the first old one instead of 0 of 3");
  assert.equal(nowhere.includes("0 of 3"), false);

  const loading = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        oldSide: { kind: "loading" },
        currentSide: { kind: "loading" },
      }),
    ),
  );
  assert.equal((loading.match(/data-compare-skeleton/g) ?? []).length, 2);
  const waitingOld = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        frame: null,
        oldSide: { kind: "loading" },
        currentSide: { kind: "ready", scene: published(currentScene, "new", 2) },
      }),
    ),
  );
  assert.equal(
    (waitingOld.match(/data-compare-skeleton/g) ?? []).length,
    2,
    "while the old side loads and no artboard was asked for, both boxes show the skeleton",
  );
  assert.equal(waitingOld.includes("isn&#x27;t in v2"), false, "the right box does not claim a missing artboard yet");
  const error = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        oldSide: { kind: "error", retry: () => {} },
        currentSide: { kind: "ready", scene: published(currentScene, "new", 2) },
      }),
    ),
  );
  assert.match(error, /Could not load this version\./);
  assert.match(error, />Retry</);
  const onlyOne = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(VersionCompareStage, {
        ...base,
        oldSide: {
          kind: "ready",
          scene: published(v2Scene([{ id: "home", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] }]), "old", 1),
        },
        currentSide: {
          kind: "ready",
          scene: published(v2Scene([{ id: "home", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] }]), "new", 2),
        },
      }),
    ),
  );
  assert.equal(onlyOne.includes('aria-label="Previous"'), false, "no navigation bar with only one frame");
});

test("comparison owns the arrows, closes the narrow panel and keeps its frame order memoised", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const workspace = read("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  const reading = read("../apps/dashboard/src/canvas/canvas-reading.tsx");
  const deck = read("../apps/dashboard/src/deck/DeckPage.tsx");
  const compare = read("../apps/dashboard/src/revisions/version-compare.tsx");
  const deckStage = read("../apps/dashboard/src/deck/DeckStage.tsx");
  assert.match(workspace, /const designKeys = route\.view === "canvas" && !comparing && interaction === null;/);
  assert.match(
    reading,
    /enabled: route\.view === "canvas" && !compareActive\(route\.revision, route\.compare\) && canvas\.interaction === null,/,
  );
  assert.match(deck, /if \(comparing\) return;/);
  const canvasCompare = workspace.slice(workspace.indexOf("onCompare="), workspace.indexOf("onRestore="));
  assert.match(canvasCompare, /frame: route\.frame \?\? activeFrame/, "comparing keeps the active artboard");
  assert.match(canvasCompare, /if \(narrowPanelViewport\(\)\) panel\.close\(\);/);
  const canvasPage = read("../apps/dashboard/src/canvas/CanvasEditorPage.tsx");
  assert.match(canvasPage, /compare: route\.compare \?\? undefined/, "the canvas-to-deck handoff keeps compare");
  const deckCompare = deck.slice(deck.indexOf("onCompare="), deck.indexOf("onRestore="));
  assert.match(deckCompare, /if \(narrowPanelViewport\(\)\) panel\.close\(\);/);
  assert.match(compare, /const order = useMemo\(\(\) => compareFrameOrder/);
  assert.match(compare, /\[choice\.id, order, onSelectFrame\]/);
  assert.equal(deckStage.includes("showPins"), false, "pin suppression lives in ScenePinsSuppressed only");
  assert.equal(compare.includes("showPins"), false);
});
