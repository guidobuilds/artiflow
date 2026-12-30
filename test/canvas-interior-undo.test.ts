import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { createServer, type Plugin } from "vite";

import { pickBodyOf } from "./helpers/artboard-pick.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const require = createRequire(new URL("../apps/dashboard/package.json", import.meta.url));
const { chromium } = require("@playwright/test") as {
  chromium: { launch: () => Promise<HarnessBrowser>; executablePath: () => string };
};
const NO_BROWSER_REASON = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const HARNESS_CACHE_DIR = fileURLToPath(new URL(`../node_modules/.vite-interior-undo-${process.pid}`, import.meta.url));

type HarnessLocator = {
  readonly waitFor: (options?: { state?: string; timeout?: number }) => Promise<void>;
  readonly fill: (value: string) => Promise<void>;
  readonly click: () => Promise<void>;
  readonly press: (key: string) => Promise<void>;
  readonly inputValue: () => Promise<string>;
  readonly getAttribute: (name: string) => Promise<string | null>;
  readonly focus: () => Promise<void>;
  readonly first: () => HarnessLocator;
  readonly count: () => Promise<number>;
  readonly isVisible: () => Promise<boolean>;
};

type HarnessFrame = {
  readonly url: () => string;
  readonly evaluate: <T, A = undefined>(fn: (arg: A) => T | Promise<T>, arg?: A) => Promise<T>;
};

type HarnessPage = {
  readonly close: () => Promise<void>;
  readonly goto: (url: string, options?: { waitUntil?: string }) => Promise<unknown>;
  readonly locator: (selector: string) => HarnessLocator;
  readonly getByRole: (role: string, options?: { name?: string | RegExp; exact?: boolean }) => HarnessLocator;
  readonly getByText: (text: string | RegExp) => HarnessLocator;
  readonly frames: () => readonly HarnessFrame[];
  readonly evaluate: <T, A = undefined>(fn: (arg: A) => T | Promise<T>, arg?: A) => Promise<T>;
  readonly keyboard: { readonly press: (key: string) => Promise<void>; readonly type: (text: string) => Promise<void> };
};

type HarnessBrowser = {
  readonly newPage: () => Promise<HarnessPage>;
  readonly close: () => Promise<void>;
};

type HarnessElement = {
  readonly querySelector: (selector: string) => HarnessElement | null;
  readonly querySelectorAll: (selector: string) => readonly HarnessElement[];
  readonly closest: (selector: string) => HarnessElement | null;
  readonly getAttribute: (name: string) => string | null;
  readonly textContent: string | null;
  readonly parentElement: HarnessElement | null;
  readonly compareDocumentPosition: (other: HarnessElement) => number;
  readonly contains: (other: HarnessElement) => boolean;
};

const HARNESS_SOURCE = String.raw`
import { act, createElement, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { applyArtboardOps } from "@artiflow/domain/artboard-ops";
import { artboardOpsFailureOf } from "@artiflow/domain/artboard-edits";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { ArtboardCard } from "/src/canvas/artboard-frame.tsx";
import { InspectorPanel } from "/src/canvas/inspector/InspectorPanel.tsx";
import { PropertyEditsProvider } from "/src/canvas/property-edits.ts";
import { propertiesTargetOf } from "/src/canvas/properties-target.ts";
import { interiorLayerLabelOf } from "/src/canvas/interior-layer-name.ts";
import { interiorSnapshotNodeAt } from "/src/canvas/interior-selection.ts";
import { elementFateIn } from "/src/canvas/element-fate-dom.ts";
import { useInteriorWrites } from "/src/canvas/hooks/useInteriorWrites.ts";
import { useInteriorSession } from "/src/canvas/hooks/useInteriorSession.ts";
import { useSceneHistory } from "/src/canvas/hooks/useSceneHistory.ts";
import { useCanvasShortcuts } from "/src/canvas/hooks/useCanvasShortcuts.ts";
import { InteriorTextToolbar } from "/src/canvas/interior-text-toolbar.tsx";
import { artboardPreviewKeyOf } from "/src/canvas/artboard-preview.ts";
import { ScenePinsSuppressed } from "/src/canvas/scene-comments.tsx";
import { TooltipProvider } from "/src/components/ui/tooltip.tsx";
import { useDismissLayer } from "/src/components/ui/use-dismiss-layer.ts";
import { DISMISS_LEVEL } from "/src/components/ui/dismiss-stack.ts";
import { pickBodyOf } from "/__artboard_pick_helper__.ts";

const ARTIFACT = "design-1";
const FRAME = "frame-1";
const INITIAL = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><main><p style="margin:0;opacity:0.6">Hello</p><p style="margin:0">Other</p><p style="margin:0">Formatted <strong>bold</strong> text</p></main></body></html>';
const stored = { html: INITIAL, seq: 0 };
const calls = { puts: [], picks: [], pickBodies: [] };
let forceConflict = false;
let networkDown = false;
let holdReplies = false;
const heldReplies = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = String(input);
  const method = (init && init.method) || "GET";
  const path = url.split("?")[0];
  if (path === "/__artboard_pick_body__") return nativeFetch(input, init);
  if (path.includes("/api/artifacts/" + ARTIFACT + "/frames/" + FRAME + "/pick")) {
    calls.picks.push(url);
    const body = await pickBodyOf({ frameId: FRAME, revisionId: null, html: stored.html });
    calls.pickBodies.push(body.html);
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (path.endsWith("/api/artifacts/" + ARTIFACT + "/frames/" + FRAME + "/html")) {
    if (method === "PUT") {
      if (networkDown) throw new TypeError("Failed to fetch");
      const body = JSON.parse(String(init.body));
      calls.puts.push(body);
      if (forceConflict) return json({ error: "stale_artboard", currentSeq: stored.seq, currentHtmlDigest: sceneArtboardDigest(stored.html) }, 409);
      const currentDigest = sceneArtboardDigest(stored.html);
      if (body.htmlDigest !== currentDigest) return json({ error: "stale_artboard", currentSeq: stored.seq, currentHtmlDigest: currentDigest }, 409);
      const invalid = artboardOpsFailureOf(body.ops);
      if (invalid !== null) return json({ error: "edit_rejected", reason: invalid.reason, currentSeq: stored.seq, currentHtmlDigest: currentDigest }, 409);
      const applied = applyArtboardOps(stored.html, body.ops, { maxBytes: 1_048_576, digest: sceneArtboardDigest });
      if (applied.rejection !== null) return json({ error: "edit_rejected", reason: applied.rejection.reason, currentSeq: stored.seq, currentHtmlDigest: currentDigest }, 409);
      const changed = applied.html !== stored.html;
      if (!changed) return json({ seq: stored.seq, htmlDigest: currentDigest, applied: 0 });
      stored.html = applied.html;
      stored.seq += 1;
      return json({ seq: stored.seq, htmlDigest: applied.digest, applied: applied.applied });
    }
    return json({ seq: stored.seq, htmlDigest: sceneArtboardDigest(stored.html), opApplied: false });
  }
  return json({ error: "not_found" }, 404);
};
const runAct = async (fn) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => { fn(); });
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  }
};
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const frame = { id: FRAME, name: "Board", x: 0, y: 0, w: 400, h: 300, page: "page-1", html: INITIAL, mode: "fixed" };
const scene = { formatVersion: 2, pages: [{ id: "page-1", name: "Page 1" }], frames: [frame], nodes: [] };
const sessionState = { scene, seq: 0, status: "saved", dirty: false, publish: "published", publishFailure: null, revisionId: "r1", headSeq: 0, publishedSeq: 0 };
const session = {
  current: {
    state: sessionState,
    savedBase: scene,
    hold: () => {},
    release: () => {},
    flush: async () => {},
    retryNow: async () => {},
    adoptSeq: (seq) => { sessionState.seq = Math.max(sessionState.seq, seq); },
  },
};
const findNodes = (root, tag) => {
  const found = [];
  const walk = (node, ancestors) => {
    if (node.tag === tag) found.push({ node, ancestors });
    for (const child of node.children) walk(child, [...ancestors, node.id]);
  };
  walk(root, []);
  return found;
};
function App() {
  const previewRef = useRef(null);
  const selectionRef = useRef(null);
  const bindRunRef = useRef(0);
  const stageRef = useRef(null);
  const [preview, setPreview] = useState({ status: "loading", key: null, html: null });
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const applyPreview = (next) =>
    setPreview((current) =>
      current.status === next.status && current.key === next.key && current.html === next.html ? current : next,
    );
  const writes = useInteriorWrites({
    artifactId: ARTIFACT,
    frame,
    session,
    frameOf: (id) => (id === FRAME ? frame : null),
    canEdit: () => true,
    previewWrite: (input) =>
      previewRef.current && typeof previewRef.current.previewWrite === "function"
        ? previewRef.current.previewWrite(input)
        : Promise.resolve(false),
    onWriteLanded: (input) => {
      const selection = selectionRef.current;
      if (selection === null || selection.frameId !== input.frameId) return;
      const removed =
        input.after === null ||
        (input.before !== null && elementFateIn(input.before, input.after, selection.hit.id) === "removed");
      if (removed) previewRef.current?.clearInteriorSelection();
    },
  });
  const { bindPick, bindRun, bound } = writes;
  bindRunRef.current = bindRun;
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/artifacts/" + ARTIFACT + "/frames/" + FRAME + "/pick")
      .then((response) => response.json())
      .then((body) => {
        if (!cancelled && body && typeof body.htmlSha256 === "string") bindPick(FRAME, body.htmlSha256, body.html);
      });
    return () => { cancelled = true; };
  }, [bindPick, bindRun, bound]);
  const history = useSceneHistory({
    session,
    scene,
    sceneWrites: true,
    selectedNode: null,
    update: () => {},
  });
  const writesSettled = !writes.holdsEdits && writes.status !== "saving" && writes.status !== "conflict" && writes.status !== "error";
  const interior = useInteriorSession({
    interiorKey: artboardPreviewKeyOf(ARTIFACT, frame, "", null),
    frame,
    artboardView: { frameId: FRAME, pageId: "page-1" },
    interaction: null,
    writesSettled,
    onInteriorOp: writes.enqueue,
    onLockedAttempt: () => {},
    frameOf: (id) => (id === FRAME ? frame : null),
    recordInteriorStep: history.recordInteriorStep,
    canEditFrame: history.canEditFrame,
    historyQueue: {
      enqueue: (ops, fallback, frameId, name, options) => writes.enqueue(ops, fallback, frameId, name, options),
      waitForFrame: (frameId) => writes.waitForFrame(frameId),
      forgetLineage: (frameId) => writes.forgetLineage(frameId),
    },
    onRetryWrite: () => writes.retry(),
    onDiscardFailedWrite: () => writes.discardFailed(),
    focusCanvas: () => stageRef.current?.focus({ preventScroll: true }),
  });
  previewRef.current = interior;
  selectionRef.current = interior.interiorSelection;
  const element = interior.interiorSelection;
  const elementSnapshot = element !== null && interior.interiorSnapshotFrame === element.frameId ? interior.interiorSnapshot : null;
  const elementNode = element === null ? null : interiorSnapshotNodeAt(elementSnapshot, element.hit.id);
  const elementRead = element === null
    ? "ready"
    : interior.interiorSnapshot !== null && interior.interiorSnapshotFrame === element.frameId
      ? elementNode !== null
        ? "ready"
        : interior.interiorReading
          ? "reading"
          : "missing"
      : interior.interiorReadFailure !== null
        ? "missing"
        : "reading";
  const target = propertiesTargetOf({
    scene,
    frames: [frame],
    notes: [],
    selected: [],
    element,
    elementRead,
    artboardSelected: null,
    snapshot: elementSnapshot,
    artboardName: "Board",
  });
  const selectedLabel = element === null ? null : interiorLayerLabelOf(elementSnapshot, element.hit.id, "Board");
  const selection = element !== null ? { kind: "element", snapshot: elementSnapshot, nodeId: element.hit.id } : { kind: "artboard", frame };
  const load = elementRead === "ready" ? { status: "ready" } : elementRead === "reading" ? { status: "loading" } : { status: "unavailable", reason: "deleted" };
  const enabled = { kind: "enabled" };
  const commands = {
    frameId: FRAME,
    lock: { control: enabled, pressed: false, run: () => {} },
    move: { control: enabled, pageId: "page-1", pages: scene.pages, run: () => {} },
    copyLink: { control: enabled, notice: null, run: async () => {} },
    download: { control: enabled, pending: false, notice: null, error: null, run: () => {} },
  };
  useDismissLayer(element !== null && propertiesOpen, () => setPropertiesOpen(false), DISMISS_LEVEL.panel);
  useDismissLayer(
    interior.interiorText !== null,
    () => interior.stopInteriorText({ restoreFocus: true }),
    DISMISS_LEVEL.textEdit,
  );
  useDismissLayer(
    element !== null,
    () => interior.clearInteriorSelection(),
    DISMISS_LEVEL.selection,
  );
  useCanvasShortcuts({
    enabled: true,
    selected: [],
    readOnly: false,
    sceneWrites: true,
    scene,
    session,
    interiorSelection: interior.interiorSelection,
    interiorSnapshotRef: interior.interiorSnapshotRef,
    interiorStructureRef: interior.interiorStructureRef,
    stepFrame: () => {},
    editScene: () => {},
    endTextEdit: () => {},
    redo: history.redo,
    undo: history.undo,
    requestInteriorMove: interior.requestInteriorMove,
    requestInteriorSnapshot: interior.requestInteriorSnapshot,
    setInteriorMoveRefusal: interior.setInteriorMoveRefusal,
    setSelected: () => {},
  });
  globalThis.__editApi = {
    select: (tag = "p", index = 0) => {
      const snapshot = interior.interiorSnapshotRef.current;
      if (snapshot === null) return null;
      const found = findNodes(snapshot.root, tag)[index];
      if (found === undefined) return null;
      interior.setInteriorSelection({
        frameId: FRAME,
        pageId: "page-1",
        hit: { id: found.node.id, ancestors: found.ancestors, tag: found.node.tag, box: found.node.box },
      });
      interior.requestInteriorSnapshot();
      return found.node.id;
    },
    requestSnapshot: () => interior.requestInteriorSnapshot(),
    beginTextEditFromCanvas: () => {
      const current = interior.interiorSelection;
      if (current === null) return false;
      interior.beginTextEdit(current.hit);
      return true;
    },
    undo: () => history.undo(),
    redo: () => history.redo(),
    enqueueFixed: (ops) =>
      writes.enqueue(ops, null, FRAME, "Board", { retain: false, baseDigest: sceneArtboardDigest(stored.html), recorded: true }),
    setConflict: (on) => { forceConflict = on; },
    setOffline: (on) => { networkDown = on; },
    setHoldReplies: (on) => { holdReplies = on; },
    releaseReplies: () => {
      holdReplies = false;
      for (const reply of heldReplies.splice(0)) interior.onInteriorReply(reply);
    },
    snapshot: () => ({
      serverHtml: stored.html,
      serverSeq: stored.seq,
      puts: calls.puts.slice(),
      picks: calls.picks.slice(),
      pickBodies: calls.pickBodies.slice(),
      preview,
      selection: interior.interiorSelection,
      snapshotFrame: interior.interiorSnapshotFrame,
      snapshotNode: elementNode
        ? { id: elementNode.id, text: elementNode.text, opacity: elementNode.styles.opacity || null, inline: elementNode.inline }
        : null,
      elementRead,
      status: writes.status,
      code: writes.code,
      notice: writes.notice,
      history: { canUndo: history.canUndo, canRedo: history.canRedo, busy: history.historyBusy, notice: history.historyNotice },
      written: writes.written.get(FRAME) || null,
      reloadVersion: typeof writes.reloadVersion === "function" ? writes.reloadVersion(FRAME) : null,
      activeLabel: document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute("aria-label") : null,
      active: document.activeElement instanceof HTMLElement
        ? {
            tag: document.activeElement.tagName,
            id: document.activeElement.id || null,
            label: document.activeElement.getAttribute("aria-label"),
            text: (document.activeElement.textContent || "").trim().slice(0, 120),
            className: typeof document.activeElement.className === "string" ? document.activeElement.className : "",
            isIframe: document.activeElement.tagName === "IFRAME",
          }
        : null,
      editingText: interior.interiorText !== null,
      textReady: interior.interiorText !== null && interior.interiorText.state !== null,
      panelOpen: element !== null && propertiesOpen,
      panelText: document.querySelector("#card-inspector") ? document.querySelector("#card-inspector").textContent || "" : "",
      target: { title: target.title, name: target.name, detail: target.detail },
      layerRow: selectedLabel === null ? null : selectedLabel.text,
      refusalTarget: interior.interiorWriteRefusal === null ? null : interior.interiorWriteRefusal.targetName,
    }),
  };
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      TooltipProvider,
      null,
      createElement(
        ScenePinsSuppressed,
        null,
        createElement(
          "div",
          {
            id: "stage",
            ref: stageRef,
            tabIndex: -1,
            className: "canvas-stage",
            style: { position: "relative", width: "400px", height: "300px" },
          },
          createElement(
            "div",
            { id: "card-frame", style: { position: "absolute", left: "0px", top: "0px", width: "400px", height: "300px" } },
            createElement(ArtboardCard, {
              designId: ARTIFACT,
              frame,
              systemSignature: "",
              interactive: false,
              textEditing: interior.interiorText !== null,
              interiorChannel: interior.interiorChannel,
              onInteriorReply: (reply) => {
                if (holdReplies && reply.kind === "patch") {
                  heldReplies.push(reply);
                  return;
                }
                interior.onInteriorReply(reply);
              },
              suppressed: writes.suppressed(frame),
              savedVersion: writes.savedVersion(FRAME),
              reloadVersion: typeof writes.reloadVersion === "function" ? writes.reloadVersion(FRAME) : null,
              replaceWhileLoading: true,
              onPreviewStatusChange: (status, key, html) => applyPreview({ status, key, html }),
            }),
          ),
        ),
        interior.interiorText === null
          ? null
          : createElement(
              "div",
              { style: { position: "fixed", left: "420px", top: "320px", zIndex: 10 } },
              createElement(InteriorTextToolbar, {
                edit: interior.interiorText,
                stage: stageRef,
                selection: { x: 0, y: 60, w: 200, h: 40 },
                onFormat: () => {},
                onStop: () => interior.stopInteriorText({ restoreFocus: true }),
              }),
            ),
        createElement(
          "div",
          { id: "card-inspector", style: { position: "absolute", left: "420px", top: "0px", width: "360px" } },
          element === null || !propertiesOpen
            ? null
            : createElement(
                PropertyEditsProvider,
                { value: interior.propertyEdits },
                createElement(InspectorPanel, {
                  selection,
                  scene,
                  access: "edit",
                  oldVersion: false,
                  locked: false,
                  load,
                  commands,
                  arrange: enabled,
                  editScene: () => {},
                  liveScene: () => scene,
                  onPlay: () => {},
                  interior,
                  elementFrameId: FRAME,
                }),
              ),
        ),
      ),
    ),
  );
}
const root = createRoot(document.getElementById("root"));
await runAct(() => root.render(createElement(App)));
`;

let sharedHarness: Promise<{
  readonly browser: HarnessBrowser;
  readonly server: Awaited<ReturnType<typeof createServer>>;
}> | null = null;

const harnessOf = () => {
  if (sharedHarness !== null) return sharedHarness;
  sharedHarness = (async () => {
    const harnessPlugin: Plugin = {
      name: "canvas-interior-undo-harness",
      resolveId(id) {
        if (id === "/__canvas_edit_harness__.ts") return "\0canvas-edit-harness.ts";
        if (id === "/__artboard_pick_helper__.ts") return "\0artboard-pick-helper.ts";
        return null;
      },
      load(id) {
        if (id === "\0canvas-edit-harness.ts") return HARNESS_SOURCE;
        if (id === "\0artboard-pick-helper.ts") {
          return [
            "const pickBodyOf = async (input) => {",
            '  const response = await fetch("/__artboard_pick_body__", {',
            '    method: "POST",',
            '    headers: { "content-type": "application/json" },',
            "    body: JSON.stringify(input),",
            "  });",
            "  return await response.json();",
            "};",
            "export { pickBodyOf };",
          ].join("\n");
        }
        return null;
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const requestUrl = req.url ?? "";
          const pathname = requestUrl.split("?")[0] ?? "";
          if (pathname === "/__artboard_pick_body__") {
            let raw = "";
            req.on("data", (chunk: string | Uint8Array) => {
              raw += String(chunk);
            });
            req.on("end", () => {
              const input = JSON.parse(raw) as Parameters<typeof pickBodyOf>[0];
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(pickBodyOf(input)));
            });
            return;
          }
          if (pathname !== "/__canvas_edit_harness__") return next();
          res.setHeader("content-type", "text/html");
          const html =
            '<!doctype html><html><head><style>html,body{margin:0;padding:0}.canvas-artboard{position:relative;width:400px;height:300px}.canvas-artboard-preview{display:block;width:400px;height:300px;border:0}</style></head><body><div id="root"></div><script type="module" src="/__canvas_edit_harness__.ts"></script></body></html>';
          void server.transformIndexHtml(requestUrl, html).then((transformed) => res.end(transformed));
        });
      },
    };
    const server = await createServer({
      configFile,
      plugins: [harnessPlugin],
      cacheDir: HARNESS_CACHE_DIR,
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      logLevel: "silent",
    });
    try {
      await server.listen();
      const browser = await chromium.launch();
      return { browser, server };
    } catch (error) {
      await server.close();
      throw error;
    }
  })();
  return sharedHarness;
};

const openHarness = async (run: (page: HarnessPage) => Promise<void>) => {
  const shared = await harnessOf();
  const address = shared.server.httpServer?.address();
  if (address === null || address === undefined || typeof address === "string")
    throw new Error("the harness server has no port");
  const page = await shared.browser.newPage();
  try {
    const errors: string[] = [];
    (page as unknown as { on: (event: string, run: (arg: unknown) => void) => void }).on("pageerror", (error) =>
      errors.push(String((error as { message?: string }).message ?? error)),
    );
    await page.goto(`http://127.0.0.1:${address.port}/__canvas_edit_harness__`);
    try {
      await until(
        () => page.evaluate(() => typeof (globalThis as unknown as { __editApi?: unknown }).__editApi === "object"),
        (ready) => ready,
        "the edit harness mounts",
        45_000,
      );
    } catch (error) {
      const body = await page.evaluate(
        () => (globalThis as unknown as { document: { body: { innerHTML: string } } }).document.body.innerHTML,
      );
      throw new Error(`${String(error)} errors=${errors.join(" | ")} body=${body.slice(0, 2000)}`);
    }
    await until(
      async () => (await snapshotOf(page)).preview.status,
      (status) => status === "ready",
      "the first preview becomes ready",
      45_000,
    );
    try {
      await run(page);
    } catch (error) {
      const snapshot = await snapshotOf(page).catch(() => null);
      throw new Error(`${String(error)} errors=${errors.join(" | ")} snapshot=${JSON.stringify(snapshot)}`);
    }
  } finally {
    await page.close();
  }
};

type EditSnapshot = {
  readonly serverHtml: string;
  readonly serverSeq: number;
  readonly puts: readonly {
    readonly ops: readonly unknown[];
    readonly htmlDigest: string;
    readonly expectedSeq: number;
  }[];
  readonly picks: readonly string[];
  readonly pickBodies: readonly string[];
  readonly preview: { readonly status: string; readonly key: string | null; readonly html: string | null };
  readonly selection: { readonly frameId: string; readonly hit: { readonly id: string } } | null;
  readonly snapshotFrame: string | null;
  readonly snapshotNode: {
    readonly id: string;
    readonly text: string;
    readonly opacity: string | null;
    readonly inline: string;
  } | null;
  readonly elementRead: string;
  readonly status: string;
  readonly code: string | null;
  readonly notice: string | null;
  readonly history: {
    readonly canUndo: boolean;
    readonly canRedo: boolean;
    readonly busy: boolean;
    readonly notice: { readonly message: string; readonly discard: boolean } | null;
  };
  readonly written: { readonly from: string; readonly to: string } | null;
  readonly reloadVersion: string | null;
  readonly activeLabel: string | null;
  readonly active: {
    readonly tag: string;
    readonly id: string | null;
    readonly label: string | null;
    readonly text: string;
    readonly className: string;
    readonly isIframe: boolean;
  } | null;
  readonly editingText: boolean;
  readonly textReady: boolean;
  readonly panelOpen: boolean;
  readonly panelText: string;
  readonly target: { readonly title: string; readonly name: string; readonly detail: string };
  readonly layerRow: string | null;
  readonly refusalTarget: string | null;
};

const snapshotOf = (page: HarnessPage) =>
  page.evaluate(() => (globalThis as unknown as { __editApi: { snapshot: () => EditSnapshot } }).__editApi.snapshot());

const callEdit = async <T>(page: HarnessPage, method: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(
    (input: { method: string; args: unknown[] }) => {
      const api = globalThis as unknown as { __editApi: Record<string, (...values: unknown[]) => unknown> };
      return api.__editApi[input.method]?.(...input.args) as T;
    },
    { method, args },
  ) as Promise<T>;

const until = async <T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  message: string,
  timeoutMs = 12_000,
): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${message}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const waitPreviewReload = async (page: HarnessPage, before: EditSnapshot, message: string) => {
  await until(
    async () => {
      const snapshot = await snapshotOf(page);
      return {
        picked: snapshot.pickBodies.length,
        loaded: snapshot.pickBodies[snapshot.pickBodies.length - 1] ?? null,
        preview: snapshot.preview,
        reloadVersion: snapshot.reloadVersion,
      };
    },
    (state) =>
      state.picked > before.pickBodies.length &&
      state.reloadVersion !== before.reloadVersion &&
      state.preview.status === "ready" &&
      state.preview.html !== null &&
      state.preview.html === state.loaded,
    message,
  );
};

const selectElement = async (page: HarnessPage, index = 0): Promise<string> => {
  const nodeId = await until(
    () => callEdit<string | null>(page, "select", "p", index),
    (value) => value !== null,
    "the element is selected",
  );
  assert.ok(nodeId !== null);
  await until(
    async () => (await snapshotOf(page)).snapshotNode?.id ?? null,
    (id) => id === nodeId,
    "the snapshot contains the selected element",
  );
  return nodeId;
};

const iframeDoc = async <T, A = undefined>(page: HarnessPage, fn: (arg: A) => T, arg?: A): Promise<T> => {
  const frames = page.frames().filter((frame) => frame.url() === "about:srcdoc");
  assert.ok(frames.length > 0, "the artboard iframe exists");
  const frame = frames[frames.length - 1];
  assert.ok(frame !== undefined);
  return frame.evaluate(fn, arg);
};

const iframeParagraph = (page: HarnessPage, index = 0) =>
  iframeDoc(
    page,
    (at: number) => {
      const doc = (
        globalThis as unknown as {
          document: {
            querySelectorAll: (selector: string) => readonly {
              readonly style: { readonly opacity: string };
              readonly textContent: string | null;
              readonly innerHTML: string;
            }[];
          };
        }
      ).document;
      const paragraphs = doc.querySelectorAll("p");
      const paragraph = paragraphs[at] ?? null;
      return {
        count: paragraphs.length,
        opacity: paragraph?.style.opacity ?? "",
        text: paragraph?.textContent ?? "",
        html: paragraph?.innerHTML ?? "",
      };
    },
    index,
  );

const iframeActive = (page: HarnessPage) =>
  iframeDoc(page, () => {
    const doc = (
      globalThis as unknown as {
        document: {
          activeElement: {
            readonly tagName?: string;
            getAttribute?: (name: string) => string | null;
          } | null;
        };
      }
    ).document;
    const active = doc.activeElement;
    return {
      tag: active?.tagName ?? "",
      editable: active?.getAttribute?.("contenteditable") ?? "",
    };
  });

const opacityField = (page: HarnessPage) => page.locator('input[aria-label="Opacity"]');
const contentField = (page: HarnessPage) => page.locator('input[aria-label="Content"], textarea[aria-label="Content"]');

const editOpacity = async (page: HarnessPage, value: string) => {
  const field = opacityField(page);
  await field.waitFor({ timeout: 10_000 });
  await field.fill(value);
  await field.press("Enter");
  await until(
    async () => (await iframeParagraph(page)).opacity,
    (opacity) => opacity === String(Number(value) / 100),
    `opacity ${value} reaches the iframe`,
  );
  await until(
    async () => (await snapshotOf(page)).snapshotNode?.opacity ?? null,
    (opacity) => opacity === String(Number(value) / 100),
    `opacity ${value} reaches the snapshot`,
  );
  await until(
    async () => (await snapshotOf(page)).history.busy,
    (busy) => !busy,
    "the opacity history write settles",
  );
};

const editText = async (page: HarnessPage, value: string) => {
  const field = contentField(page);
  await field.waitFor({ timeout: 10_000 });
  await field.fill(value);
  await field.press("Meta+Enter");
  await until(
    async () => (await iframeParagraph(page)).text,
    (text) => text === value,
    `text ${value} reaches the iframe`,
  );
  await until(
    async () => (await snapshotOf(page)).snapshotNode?.text ?? null,
    (text) => text === value,
    `text ${value} reaches the snapshot`,
  );
  await until(
    async () => (await snapshotOf(page)).history.busy,
    (busy) => !busy,
    "the text history write settles",
  );
};

const settleHistory = async (page: HarnessPage, settle: () => Promise<void>) => {
  await settle();
  await until(
    async () => (await snapshotOf(page)).history.busy,
    (busy) => !busy,
    "the history run settles",
  );
};

const selectFormatted = async (page: HarnessPage): Promise<string> => {
  const nodeId = await selectElement(page, 2);
  await until(
    async () => (await snapshotOf(page)).snapshotNode?.text ?? null,
    (text) => text === "Formatted bold text",
    "the formatted paragraph snapshot arrives",
  );
  return nodeId;
};

const waitTextEditing = async (page: HarnessPage) => {
  await until(
    async () => {
      const snapshot = await snapshotOf(page);
      const active = await iframeActive(page);
      return { editing: snapshot.editingText, ready: snapshot.textReady, active };
    },
    (state) => state.editing && state.ready && state.active.tag === "P" && state.active.editable === "true",
    "text editing starts in the iframe",
  );
};

const startTextEditFromProperties = async (page: HarnessPage) => {
  const button = page.getByRole("button", { name: "Edit text on canvas" });
  await button.waitFor({ timeout: 10_000 });
  await button.click();
  await waitTextEditing(page);
};

const startTextEditFromCanvas = async (page: HarnessPage) => {
  const started = await callEdit<boolean>(page, "beginTextEditFromCanvas");
  assert.equal(started, true, "the canvas started the text edit");
  await waitTextEditing(page);
};

test(
  "Escape from Properties returns focus to the button and undo restores the formatted HTML",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      const selected = await selectFormatted(page);
      await startTextEditFromProperties(page);
      await page.keyboard.type("Changed");
      await until(
        async () => (await iframeParagraph(page, 2)).text,
        (text) => text === "Changed",
        "the typed text replaces the paragraph",
      );
      await page.keyboard.press("Escape");
      await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return {
            editing: snapshot.editingText,
            active: snapshot.active,
            selection: snapshot.selection,
            panelOpen: snapshot.panelOpen,
            server: snapshot.serverHtml,
          };
        },
        (state) =>
          !state.editing &&
          state.server.includes(">Changed</p>") &&
          state.active?.className === "canvas-stage" &&
          state.panelOpen &&
          state.selection?.hit.id === selected,
        "Escape saves and returns focus to the canvas when the Properties button is gone",
      );
      assert.equal((await iframeParagraph(page, 2)).html, "Changed");
      assert.match((await snapshotOf(page)).panelText, /Changed/);
      await page.keyboard.press("Meta+z");
      await until(
        async () => {
          const paragraph = await iframeParagraph(page, 2);
          const snapshot = await snapshotOf(page);
          return {
            html: paragraph.html,
            server: snapshot.serverHtml,
            panel: snapshot.panelText,
            node: snapshot.snapshotNode?.text ?? null,
            busy: snapshot.history.busy,
          };
        },
        (state) =>
          state.html === "Formatted <strong>bold</strong> text" &&
          state.server.includes("Formatted <strong>bold</strong> text") &&
          state.panel.includes("Formatted bold text") &&
          state.node === "Formatted bold text" &&
          !state.busy,
        "Cmd+Z restores the earlier formatted HTML in the iframe, panel and server",
      );
      assert.match((await snapshotOf(page)).serverHtml, /Formatted <strong>bold<\/strong> text/);
      await page.keyboard.press("Meta+Shift+z");
      await until(
        async () => {
          const paragraph = await iframeParagraph(page, 2);
          const snapshot = await snapshotOf(page);
          return {
            html: paragraph.html,
            server: snapshot.serverHtml,
            panel: snapshot.panelText,
            node: snapshot.snapshotNode?.text ?? null,
            busy: snapshot.history.busy,
          };
        },
        (state) =>
          state.html === "Changed" &&
          state.server.includes(">Changed</p>") &&
          state.panel.includes("Changed") &&
          state.node === "Changed" &&
          !state.busy,
        "Cmd+Shift+Z brings the edited HTML back",
      );
    });
  },
);

test(
  "Escape from Properties returns focus to the button when it is still there and Cmd+Z undoes from it",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      const selected = await selectFormatted(page);
      await startTextEditFromProperties(page);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.type(" more");
      await until(
        async () => {
          const paragraph = await iframeParagraph(page, 2);
          return { text: paragraph.text, html: paragraph.html };
        },
        (paragraph) =>
          paragraph.text === "Formatted bold text more" && paragraph.html.includes("<strong>bold</strong>"),
        "typing keeps the inline formatting",
      );
      await page.keyboard.press("Escape");
      await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return {
            editing: snapshot.editingText,
            active: snapshot.active,
            selection: snapshot.selection,
            panelOpen: snapshot.panelOpen,
            server: snapshot.serverHtml,
          };
        },
        (state) =>
          !state.editing &&
          state.server.includes("Formatted <strong>bold</strong> text more") &&
          state.active?.tag === "BUTTON" &&
          state.active.text === "Edit text on canvas" &&
          state.panelOpen &&
          state.selection?.hit.id === selected,
        "Escape saves and returns focus to the Edit text on canvas button",
      );
      await page.keyboard.press("Meta+z");
      await until(
        async () => {
          const paragraph = await iframeParagraph(page, 2);
          const snapshot = await snapshotOf(page);
          return {
            html: paragraph.html,
            server: snapshot.serverHtml,
            panel: snapshot.panelText,
            node: snapshot.snapshotNode?.text ?? null,
            busy: snapshot.history.busy,
          };
        },
        (state) =>
          state.html === "Formatted <strong>bold</strong> text" &&
          state.server.includes("Formatted <strong>bold</strong> text") &&
          state.panel.includes("Formatted bold text") &&
          !state.panel.includes("Formatted bold text more") &&
          state.node === "Formatted bold text" &&
          !state.busy,
        "Cmd+Z from the focused button restores the earlier HTML",
      );
      await page.keyboard.press("Meta+Shift+z");
      await until(
        async () => {
          const paragraph = await iframeParagraph(page, 2);
          const snapshot = await snapshotOf(page);
          return {
            html: paragraph.html,
            server: snapshot.serverHtml,
            node: snapshot.snapshotNode?.text ?? null,
            busy: snapshot.history.busy,
          };
        },
        (state) =>
          state.html === "Formatted <strong>bold</strong> text more" &&
          state.server.includes("Formatted <strong>bold</strong> text more") &&
          state.node === "Formatted bold text more" &&
          !state.busy,
        "Cmd+Shift+Z from the focused button brings the edit back",
      );
    });
  },
);

test(
  "Escape from the canvas returns focus to the stage with the element selected",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      const selected = await selectFormatted(page);
      await startTextEditFromCanvas(page);
      await page.keyboard.type("Changed");
      await until(
        async () => (await iframeParagraph(page, 2)).text,
        (text) => text === "Changed",
        "the typed text replaces the paragraph",
      );
      await page.keyboard.press("Escape");
      const state = await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return {
            editing: snapshot.editingText,
            active: snapshot.active,
            selection: snapshot.selection,
            server: snapshot.serverHtml,
          };
        },
        (snapshot) =>
          !snapshot.editing &&
          snapshot.server.includes(">Changed</p>") &&
          snapshot.active?.className === "canvas-stage" &&
          snapshot.selection?.hit.id === selected,
        "Escape saves and returns focus to the canvas",
      );
      assert.equal(state.active?.tag, "DIV");
      assert.equal(state.active?.isIframe, false);
    });
  },
);

test("Done in the text bar returns focus by where editing started", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectFormatted(page);
    await startTextEditFromProperties(page);
    const done = page.getByRole("button", { name: "Done" });
    await done.waitFor({ timeout: 10_000 });
    await done.click();
    await until(
      async () => {
        const snapshot = await snapshotOf(page);
        return { editing: snapshot.editingText, active: snapshot.active };
      },
      (state) => !state.editing && state.active?.tag === "BUTTON" && state.active.text === "Edit text on canvas",
      "Done returns focus to the Properties button",
    );
    await startTextEditFromCanvas(page);
    const doneAgain = page.getByRole("button", { name: "Done" });
    await doneAgain.waitFor({ timeout: 10_000 });
    await doneAgain.click();
    await until(
      async () => {
        const snapshot = await snapshotOf(page);
        return { editing: snapshot.editingText, active: snapshot.active };
      },
      (state) => !state.editing && state.active?.className === "canvas-stage",
      "Done returns focus to the canvas",
    );
  });
});

test("pressing somewhere else ends editing with focus where pressed", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    const selected = await selectFormatted(page);
    await startTextEditFromProperties(page);
    const field = opacityField(page);
    await field.waitFor({ timeout: 10_000 });
    await field.click();
    const state = await until(
      async () => {
        const snapshot = await snapshotOf(page);
        return {
          editing: snapshot.editingText,
          activeLabel: snapshot.activeLabel,
          active: snapshot.active,
          selection: snapshot.selection,
          panelOpen: snapshot.panelOpen,
        };
      },
      (snapshot) =>
        !snapshot.editing &&
        snapshot.activeLabel === "Opacity" &&
        snapshot.selection?.hit.id === selected &&
        snapshot.panelOpen,
      "pressing the Opacity field ends editing and keeps focus there",
    );
    assert.equal(state.active?.isIframe, false);
  });
});

test("opacity undo and redo change the iframe and the field", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectElement(page);
    await editOpacity(page, "50");
    assert.equal((await opacityField(page).inputValue()).trim(), "50");

    await settleHistory(page, async () => {
      await callEdit(page, "undo");
    });
    await until(
      async () => (await iframeParagraph(page)).opacity,
      (value) => value === "0.6",
      "undo restores the iframe",
    );
    await until(
      async () => (await opacityField(page).inputValue()).trim(),
      (value) => value === "60",
      "undo restores the field",
    );
    await until(
      async () => (await snapshotOf(page)).snapshotNode?.opacity ?? null,
      (value) => value === "0.6",
      "undo restores the snapshot",
    );
    assert.match((await snapshotOf(page)).serverHtml, /opacity: ?0\.6/);

    await settleHistory(page, async () => {
      await callEdit(page, "redo");
    });
    await until(
      async () => (await iframeParagraph(page)).opacity,
      (value) => value === "0.5",
      "redo changes the iframe",
    );
    await until(
      async () => (await opacityField(page).inputValue()).trim(),
      (value) => value === "50",
      "redo changes the field",
    );
    assert.match((await snapshotOf(page)).serverHtml, /opacity: ?0\.5/);
  });
});

test("text undo and redo change the iframe and the field", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectElement(page);
    await editText(page, "After");
    await settleHistory(page, async () => {
      await callEdit(page, "undo");
    });
    await until(
      async () => (await iframeParagraph(page)).text,
      (value) => value === "Hello",
      "undo restores the text in the iframe",
    );
    await until(
      async () => contentField(page).inputValue(),
      (value) => value === "Hello",
      "undo restores the text field",
    );
    await settleHistory(page, async () => {
      await callEdit(page, "redo");
    });
    await until(
      async () => (await iframeParagraph(page)).text,
      (value) => value === "After",
      "redo changes the text in the iframe",
    );
    await until(
      async () => contentField(page).inputValue(),
      (value) => value === "After",
      "redo changes the text field",
    );
  });
});

test("a structural write reloads the preview and shows it", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    const selected = await selectElement(page, 0);
    const before = await snapshotOf(page);
    const beforePicks = before.picks.length;
    const secondId = await callEdit<string | null>(page, "select", "p", 1);
    assert.ok(secondId !== null && secondId !== selected);
    await callEdit(page, "select", "p", 0);
    await callEdit(page, "enqueueFixed", [{ kind: "remove", nodeId: secondId }]);
    await until(
      async () => (await snapshotOf(page)).serverHtml,
      (html) => !html.includes("Other"),
      "the removal reaches the server",
    );
    await waitPreviewReload(page, before, "the preview reloads from the server");
    await until(
      async () => (await iframeParagraph(page)).count,
      (count) => count === 2,
      "the reload removes the paragraph",
    );
    const after = await snapshotOf(page);
    assert.ok(after.picks.length > beforePicks, "the preview was reloaded from the server");
    assert.equal(after.selection?.hit.id, selected, "the remaining element stays selected");
  });
});

test(
  "a structural write removing the selected element clears the removed selection",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      const selected = await selectElement(page, 0);
      await callEdit(page, "enqueueFixed", [{ kind: "remove", nodeId: selected }]);
      await until(
        async () => (await snapshotOf(page)).serverHtml,
        (html) => !html.includes("Hello"),
        "the removal reaches the server",
      );
      await until(
        async () => (await snapshotOf(page)).selection,
        (selection) => selection === null,
        "the removed selection is cleared",
      );
    });
  },
);

test(
  "a content edit, undo and redo keep the header, layer row and next refusal on the new name",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      await selectElement(page, 0);
      const expectName = async (text: string) => {
        await until(
          async () => (await snapshotOf(page)).target,
          (target) => target.title === text && target.name === `Text “${text}”` && target.detail === "Text · Board",
          `the header names ${text}`,
        );
        await until(
          async () => (await snapshotOf(page)).layerRow,
          (row) => row === `Text “${text}”`,
          `the layer row names ${text}`,
        );
      };
      await expectName("Hello");
      await editText(page, "Changed");
      await expectName("Changed");
      await settleHistory(page, async () => {
        await callEdit(page, "undo");
      });
      await expectName("Hello");
      await settleHistory(page, async () => {
        await callEdit(page, "redo");
      });
      await expectName("Changed");
      await callEdit(page, "setOffline", true);
      const field = opacityField(page);
      await field.waitFor({ timeout: 10_000 });
      await field.focus();
      await field.fill("50");
      await field.press("Enter");
      await until(
        async () => (await snapshotOf(page)).refusalTarget,
        (name) => name === "Text “Changed” in Board",
        "the next notice names the new name",
      );
      await callEdit(page, "setOffline", false);
      await page.getByRole("button", { name: "Use saved value" }).click();
    });
  },
);

test("a missing bridge answer leads to a preview reload", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectElement(page);
    await editOpacity(page, "50");
    const before = await snapshotOf(page);
    await callEdit(page, "setHoldReplies", true);
    await settleHistory(page, async () => {
      await callEdit(page, "undo");
    });
    await waitPreviewReload(page, before, "the missing bridge answer reloads the preview");
    await until(
      async () => (await iframeParagraph(page)).opacity,
      (value) => value === "0.6",
      "the reload shows the undone value",
    );
    await until(
      async () => (await opacityField(page).inputValue()).trim(),
      (value) => value === "60",
      "the field shows the undone value",
    );
  });
});

test("a conflict changes nothing on the screen", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectElement(page);
    await editOpacity(page, "50");
    const before = await snapshotOf(page);
    const beforePicks = before.picks.length;
    await callEdit(page, "setConflict", true);
    await settleHistory(page, async () => {
      await callEdit(page, "undo");
    });
    const after = await snapshotOf(page);
    assert.equal(after.serverHtml, before.serverHtml, "the server state is untouched");
    assert.equal(after.picks.length, beforePicks, "no preview reload happened");
    assert.equal((await iframeParagraph(page)).opacity, "0.5");
    assert.equal((await opacityField(page).inputValue()).trim(), "50");
    assert.equal(after.history.notice?.message ?? "", "The artboard changed, so this could not be undone.");
    await callEdit(page, "setConflict", false);
  });
});

test("two quick undos land on the first value", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    await selectElement(page);
    await editOpacity(page, "50");
    await editOpacity(page, "40");
    await settleHistory(page, async () => {
      await callEdit(page, "undo");
      await callEdit(page, "undo");
    });
    await until(
      async () => (await iframeParagraph(page)).opacity,
      (value) => value === "0.6",
      "both undos reach the iframe",
    );
    await until(
      async () => (await opacityField(page).inputValue()).trim(),
      (value) => value === "60",
      "both undos reach the field",
    );
    assert.match((await snapshotOf(page)).serverHtml, /opacity: ?0\.6/);
  });
});

test(
  "an edit made at once after an undo is kept and checked against the new screen",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      await selectElement(page);
      await editOpacity(page, "50");
      await callEdit(page, "setHoldReplies", true);
      await settleHistory(page, async () => {
        await callEdit(page, "undo");
      });
      const field = contentField(page);
      await field.waitFor({ timeout: 10_000 });
      await field.fill("After");
      await field.press("Meta+Enter");
      await callEdit(page, "releaseReplies");
      await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return { html: snapshot.serverHtml, history: snapshot.history.busy };
        },
        (state) => !state.history && /opacity: ?0\.6/.test(state.html) && state.html.includes(">After</p>"),
        "both the undo and the edit reach the server",
      );
      await until(
        async () => {
          const paragraph = await iframeParagraph(page);
          return { opacity: paragraph.opacity, text: paragraph.text };
        },
        (value) => value.opacity === "0.6" && value.text === "After",
        "the screen shows both changes",
      );
    });
  },
);

test(
  "a connection loss shows the refused save under the field and returns focus after either action",
  { skip: NO_BROWSER_REASON },
  async () => {
    await openHarness(async (page) => {
      const nodeId = await selectElement(page, 1);
      const message = "Opacity was not saved. The saved value is 100%.";
      const field = opacityField(page);
      await field.waitFor({ timeout: 10_000 });
      await callEdit(page, "setOffline", true);
      await field.focus();
      await field.fill("50");
      await field.press("Enter");
      await page.getByText(message).waitFor({ timeout: 10_000 });
      const layout = await page.evaluate((text) => {
        const view = globalThis as unknown as {
          document: {
            querySelector: (selector: string) => HarnessElement | null;
            activeElement: HarnessElement | null;
          };
          Node: { DOCUMENT_POSITION_FOLLOWING: number };
        };
        const panel = view.document.querySelector("#card-inspector");
        const input = panel?.querySelector('input[aria-label="Opacity"]') ?? null;
        const paragraph =
          panel === null
            ? null
            : (Array.from(panel.querySelectorAll('p[role="status"]')).find((entry) => entry.textContent === text) ??
              null);
        const notice = paragraph?.parentElement ?? null;
        const grid = input?.closest(".inspector-property-grid") ?? null;
        return {
          count:
            panel === null
              ? 0
              : Array.from(panel.querySelectorAll('p[role="status"]')).filter((entry) => entry.textContent === text)
                  .length,
          messageId: paragraph?.getAttribute("id") ?? null,
          noticeAfterField:
            input !== null && notice !== null
              ? (input.compareDocumentPosition(notice) & view.Node.DOCUMENT_POSITION_FOLLOWING) !== 0
              : false,
          noticeInGrid: grid !== null && notice !== null ? grid.contains(notice) : false,
          describedBy: (input?.getAttribute("aria-describedby") ?? "").split(" ").filter((entry) => entry !== ""),
          invalid: input?.getAttribute("aria-invalid") ?? null,
          active: view.document.activeElement?.getAttribute("aria-label") ?? null,
        };
      }, message);
      assert.equal(layout.count, 1, "the message is announced once");
      assert.ok(layout.messageId !== null && layout.messageId !== "");
      assert.equal(layout.noticeAfterField, true, "the message is under the field");
      assert.equal(layout.noticeInGrid, true, "the message is inside the property grid");
      assert.equal(layout.invalid, "true");
      assert.equal(layout.describedBy.includes(layout.messageId), true);
      assert.equal(layout.active, "Opacity", "focus does not move when the message appears");

      await page.getByRole("button", { name: "Use saved value" }).click();
      await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return { active: snapshot.activeLabel, text: snapshot.panelText };
        },
        (state) => state.active === "Opacity" && !state.text.includes(message),
        "Use saved value clears the message and focuses the field",
      );
      await until(
        () => opacityField(page).inputValue(),
        (value) => value.trim() === "100",
        "Use saved value restores the saved field value",
      );

      await callEdit(page, "setOffline", true);
      await field.focus();
      await field.fill("40");
      await field.press("Enter");
      await page.getByText(message).waitFor({ timeout: 10_000 });
      await callEdit(page, "setOffline", false);
      await page.getByRole("button", { name: "Try again" }).click();
      await until(
        async () => {
          const snapshot = await snapshotOf(page);
          return { active: snapshot.activeLabel, text: snapshot.panelText, seq: snapshot.serverSeq };
        },
        (state) => state.active === "Opacity" && !state.text.includes(message) && state.seq > 0,
        "a successful Try again clears the message and focuses the field",
      );
      assert.equal((await snapshotOf(page)).selection?.hit.id, nodeId);
    });
  },
);

test("an element stays selected with the focus in its field after undo", { skip: NO_BROWSER_REASON }, async () => {
  await openHarness(async (page) => {
    const nodeId = await selectElement(page);
    await editOpacity(page, "50");
    const field = opacityField(page);
    await field.focus();
    assert.equal((await snapshotOf(page)).activeLabel, "Opacity");
    await settleHistory(page, async () => {
      await callEdit(page, "undo");
    });
    await until(
      async () => (await opacityField(page).inputValue()).trim(),
      (value) => value === "60",
      "the field shows the restored value",
    );
    const after = await snapshotOf(page);
    assert.equal(after.selection?.hit.id, nodeId, "the element keeps its selection");
    assert.equal(after.activeLabel, "Opacity", "focus stays in the field");
  });
});

after(async () => {
  if (sharedHarness === null) return;
  const shared = await sharedHarness.catch(() => null);
  if (shared === null) return;
  try {
    await shared.browser.close();
  } finally {
    await shared.server.close();
    rmSync(HARNESS_CACHE_DIR, { recursive: true, force: true });
  }
});
