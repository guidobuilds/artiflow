import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, test } from "node:test";

import { SCENE_FORMAT_VERSION, surfaceLayout, type Scene, type SceneFrame } from "@artiflow/domain/scene";

register("./helpers/canvas-hook-loader.mjs", import.meta.url);

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;

type HookRuntime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: HookRuntime };

const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);

const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

type GestureModule = {
  readonly useStageGestures: (props: unknown) => {
    readonly startFrameDrag: (event: unknown, entry: SceneFrame) => void;
    readonly onFramePointerMove: (event: unknown) => void;
    readonly onFramePointerUp: (event: unknown) => void;
    readonly onFramePointerCancel: (event: unknown) => void;
  };
};

type SessionModule = {
  readonly useInteriorSession: (props: unknown) => {
    readonly interiorChannel: { current: unknown };
    readonly interiorView: { current: { readonly frameId: string | null; readonly pageId: string | null } };
    readonly interiorSnapshotRef: { current: unknown };
    readonly interiorSnapshot: unknown;
    readonly interiorSnapshotFrame: string | null;
    readonly interiorSnapshotSource?: string | null;
    readonly setInteriorSelection: (selection: unknown) => void;
    readonly interiorExport: {
      readonly pending: boolean;
      readonly notice: string | null;
      readonly error: string | null;
    };
    readonly requestInteriorSnapshot: () => void;
    readonly requestInteriorHit: (
      kind: "hover" | "select",
      point: { readonly x: number; readonly y: number },
    ) => string | null;
    readonly onInteriorReply: (reply: unknown) => void;
  };
};

type ExportModule = {
  readonly useArtboardExport: (props: unknown) => {
    readonly runInteriorExport: (request: { readonly target: "artboard"; readonly scale: 2 }) => Promise<void>;
  };
};

type ShortcutModule = {
  readonly useInteriorCommentShortcut: (props: unknown) => void;
};

const { useStageGestures } = await canvasModule<GestureModule>("hooks/useStageGestures.ts");
const { useInteriorSession } = await canvasModule<SessionModule>("hooks/useInteriorSession.ts");
const { useArtboardExport } = await canvasModule<ExportModule>("hooks/useArtboardExport.ts");
const { useInteriorCommentShortcut } = await canvasModule<ShortcutModule>("hooks/useInteriorCommentShortcut.ts");
const { canvasCommentPickAllowedOf, canvasPickNoticeShownOf } = await canvasModule<{
  readonly canvasCommentPickAllowedOf: (input: {
    selecting: boolean;
    canComment: boolean;
    sceneDraft: boolean;
    interiorComposing: boolean;
  }) => boolean;
  readonly canvasPickNoticeShownOf: (input: {
    selecting: boolean;
    sceneDraft: boolean;
    interiorComposing: boolean;
  }) => boolean;
}>("interior-comments.ts");
const { interiorSnapshotMissingOf } = await canvasModule<{
  readonly interiorSnapshotMissingOf: (input: {
    frameId: string | null;
    snapshotFrame: string | null;
    snapshot: unknown;
  }) => boolean;
}>("interior-comments.ts");
const { artboardPreviewKeyOf } = await canvasModule<{
  readonly artboardPreviewKeyOf: (
    designId: string,
    frame: SceneFrame,
    systemSignature?: string,
    revisionId?: string | null,
  ) => string | null;
}>("artboard-preview.ts");
const { artboardSelectionCommandOf } = await canvasModule<{
  readonly artboardSelectionCommandOf: (deps: unknown) => (id: string) => void;
}>("hooks/useArtboardSelection.ts");
const { canvasArrangeOf } = await canvasModule<{
  readonly canvasArrangeOf: (
    control: { readonly kind: string; readonly reason?: string },
    editLocked: boolean,
  ) => unknown;
}>("canvas-access.ts");
const { frameDoubleClickStartsTextEditOf } = await canvasModule<{
  readonly frameDoubleClickStartsTextEditOf: (tool: string, readOnly: boolean) => boolean;
}>("canvas-access.ts");
const { publishedExportRevisionOf } = await canvasModule<{
  readonly publishedExportRevisionOf: (input: {
    readonly publishedArtboards: boolean;
    readonly displayedRevisionId: string | null;
  }) => string | null;
}>("canvas-access.ts");
const { ARTBOARD_EXPORT_FAILED } = await canvasModule<{ readonly ARTBOARD_EXPORT_FAILED: string }>(
  "artboard-export.ts",
);

const realFetch = globalThis.fetch;
const globals = globalThis as unknown as Record<string, unknown>;
const realWindow = globals.window;
const realHTMLElement = globals.HTMLElement;

afterEach(() => {
  globalThis.fetch = realFetch;
  globals.window = realWindow;
  globals.HTMLElement = realHTMLElement;
  canvasHookRuntime.unmount();
});

const sceneOf = (): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "frame-1",
      name: "Board",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      page: "page-1",
      nodes: [
        { id: "a", type: "rect", x: 20, y: 20, w: 60, h: 40, fill: "#000000" },
        { id: "b", type: "rect", x: 100, y: 20, w: 60, h: 40, fill: "#000000" },
      ],
    },
  ],
  nodes: [],
});

type ElementStub = {
  readonly style: { transform: string; width: string; height: string };
  readonly setPointerCapture: (pointerId: number) => void;
  readonly hasPointerCapture: (pointerId: number) => boolean;
  readonly releasePointerCapture: (pointerId: number) => void;
  readonly getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  };
};

const mountGestures = (input: {
  scene: Scene;
  selected?: string[];
  allowEdits?: boolean;
  readOnly?: boolean;
  sceneWrites?: boolean;
  artboardSelected?: string | null;
}) => {
  const { scene } = input;
  const frame = scene.frames[0] as SceneFrame;
  const selected = input.selected ?? [];
  const captures: number[] = [];
  const captured = new Set<number>();
  const stopCalls: number[] = [];
  const selectArtboard: string[] = [];
  const updates: Scene[] = [];
  const commits: Scene[] = [];
  const setSelected: unknown[] = [];
  let holds = 0;
  let releases = 0;
  const elements = new Map<string, ElementStub>();
  for (const id of ["frame-1", "a", "b"]) {
    elements.set(id, {
      style: { transform: "", width: "", height: "" },
      setPointerCapture: (pointerId: number) => {
        captures.push(pointerId);
        captured.add(pointerId);
      },
      hasPointerCapture: (pointerId: number) => captured.has(pointerId),
      releasePointerCapture: (pointerId: number) => captured.delete(pointerId),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
    });
  }
  const stage = {
    current: {
      querySelector: (selector: string) => {
        const match = /\[data-(?:frame-id|node-id)="([^"]+)"\]/.exec(selector);
        return match === null ? null : (elements.get(match[1] ?? "") ?? null);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
    },
  };
  const layout = surfaceLayout(scene.frames, []);
  const placementOf = (id: string) => {
    const placement = layout.placements.find((entry) => entry.frameId === id);
    return placement === undefined ? { x: 0, y: 0 } : { x: placement.x, y: placement.y };
  };
  const interior = {
    artboardFrame: frame,
    interiorEditing: false,
    clearInteriorSelection: () => {},
    interiorHoverId: { current: null },
    interiorHoverAt: { current: null },
    setInteriorHover: () => {},
    interiorMoveDrag: { current: null },
    requestInteriorHit: () => null,
    interiorPressPoint: { current: null },
    interiorChannel: { current: null },
    interiorSeq: { current: 0 },
    interiorEditHit: { current: null },
    interiorTextRef: { current: null },
    setInteriorText: () => {},
    stopInteriorText: () => {},
    interiorSelection: null,
    interiorMoveDragged: { current: false },
    setInteriorMoveRefusal: () => {},
    setInteriorMoveOffset: () => {},
    interiorMoveHit: { current: null },
  };
  const props = {
    stage,
    scale: 1,
    placementOf,
    view: { x: 0, y: 0 },
    layout,
    visibleNotes: [],
    frame,
    readOnly: input.readOnly ?? false,
    allowEdits: input.allowEdits ?? true,
    sceneWrites: input.sceneWrites ?? true,
    endTextEdit: () => {},
    isSelected: (id: string) => selected.includes(id),
    selected,
    setSelected: (next: unknown) => setSelected.push(next),
    session: {
      current: {
        state: { scene },
        hold: () => {
          holds += 1;
        },
        release: () => {
          releases += 1;
        },
      },
    },
    scene,
    update: (next: Scene) => updates.push(next),
    commitEdit: (before: Scene) => commits.push(before),
    spaceHeld: { current: false },
    startPan: () => {},
    panDrag: { current: null },
    onPanMove: () => {},
    endPan: () => {},
    setMarquee: () => {},
    setArtboardSelected: () => {},
    artboardSelected: input.artboardSelected ?? null,
    selectArtboard: (id: string) => selectArtboard.push(id),
    interaction: null,
    setInteraction: () => {},
    showFrame: () => {},
    freezeView: () => {},
    interior,
  };
  const Harness = (given: unknown) => useStageGestures(given);
  canvasHookRuntime.mount(Harness, props);
  const elementOf = (id: string): ElementStub => {
    const element = elements.get(id);
    if (element === undefined) throw new Error(`missing element ${id}`);
    return element;
  };
  const eventOf = (
    element: ElementStub,
    patch: {
      readonly button?: number;
      readonly pointerId?: number;
      readonly clientX?: number;
      readonly clientY?: number;
    },
  ) => ({
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    currentTarget: element,
    stopPropagation: () => stopCalls.push(1),
    preventDefault: () => {},
    ...patch,
  });
  return {
    gestures: canvasHookRuntime.value as ReturnType<GestureModule["useStageGestures"]>,
    frame,
    placementOf,
    elementOf,
    eventOf,
    selectArtboard,
    updates,
    commits,
    setSelected,
    captures,
    stopCalls,
    holds: () => holds,
    releases: () => releases,
  };
};

test("a writer press on a frame selects it and drags it in one commit and one update", () => {
  const scene = sceneOf();
  const frame = scene.frames[0] as SceneFrame;
  const run = mountGestures({ scene, artboardSelected: null });
  const frameElement = run.elementOf("frame-1");
  run.gestures.startFrameDrag(run.eventOf(frameElement, { clientX: 100, clientY: 80 }), frame);
  assert.deepEqual(run.selectArtboard, ["frame-1"], "a normal frame press selects the artboard");
  assert.deepEqual(run.captures, [1], "the frame drag captures the pointer");
  assert.equal(run.stopCalls.length, 1, "the frame press stops before the stage marquee");
  run.gestures.onFramePointerMove(run.eventOf(frameElement, { clientX: 120, clientY: 100 }));
  assert.equal(run.updates.length, 0, "pointer movement paints without publishing the scene");
  assert.match(frameElement.style.transform, /translate\(20px, 20px\)/);
  run.gestures.onFramePointerUp(run.eventOf(frameElement, { clientX: 120, clientY: 100 }));
  assert.equal(run.updates.length, 1, "the release publishes one scene");
  assert.equal(run.commits.length, 1, "the release closes one history entry");
  const layout = surfaceLayout(scene.frames, []);
  const placement = layout.placements.find((entry) => entry.frameId === "frame-1");
  const expectedX = (placement?.x ?? 0) + layout.origin.x + 20;
  const expectedY = (placement?.y ?? 0) + layout.origin.y + 20;
  assert.deepEqual(
    { x: run.updates[0]?.frames[0]?.x, y: run.updates[0]?.frames[0]?.y },
    { x: expectedX, y: expectedY },
  );
  assert.deepEqual(
    { x: run.commits[0]?.frames[0]?.x, y: run.commits[0]?.frames[0]?.y },
    { x: frame.x, y: frame.y },
    "history records the scene before the drag",
  );
  assert.equal(run.holds(), 1);
  assert.equal(run.releases(), 1);
  assert.equal(frameElement.style.transform, "", "the painted offset is restored when the drag settles");
});

test("a press inside a multi-selection drags the group without clearing the selection", () => {
  const scene = sceneOf();
  const frame = scene.frames[0] as SceneFrame;
  const selected = ["a", "b"];
  const run = mountGestures({ scene, selected, artboardSelected: null });
  const frameElement = run.elementOf("frame-1");
  const nodeA = run.elementOf("a");
  const nodeB = run.elementOf("b");
  const at = run.placementOf("frame-1");
  run.gestures.startFrameDrag(run.eventOf(frameElement, { clientX: at.x + 60, clientY: at.y + 40 }), frame);
  assert.deepEqual(run.selectArtboard, [], "the group press never clears the selection by selecting the artboard");
  assert.deepEqual(run.setSelected, [], "the selection stays exactly as it was");
  assert.deepEqual(run.captures, [1], "the group drag captures the pointer");
  run.gestures.onFramePointerMove(run.eventOf(frameElement, { clientX: at.x + 80, clientY: at.y + 60 }));
  assert.equal(run.updates.length, 0, "group movement paints without publishing the scene");
  assert.match(nodeA.style.transform, /translate\(20px, 20px\)/);
  assert.match(nodeB.style.transform, /translate\(20px, 20px\)/);
  run.gestures.onFramePointerUp(run.eventOf(frameElement, { clientX: at.x + 80, clientY: at.y + 60 }));
  assert.equal(run.updates.length, 1, "the group release publishes one scene");
  assert.equal(run.commits.length, 1, "the group drag closes one history entry");
  const moved = run.updates[0]?.frames[0];
  assert.equal(moved?.x, frame.x, "the frame around the selection does not move");
  assert.deepEqual(
    moved?.nodes?.map((node) => ({ id: node.id, x: node.x, y: node.y })),
    [
      { id: "a", x: 40, y: 40 },
      { id: "b", x: 120, y: 40 },
    ],
  );
});

test("a reader press selects the artboard without starting a drag or writing", () => {
  const scene = sceneOf();
  const frame = scene.frames[0] as SceneFrame;
  const run = mountGestures({
    scene,
    allowEdits: false,
    readOnly: true,
    sceneWrites: false,
    artboardSelected: null,
  });
  const frameElement = run.elementOf("frame-1");
  run.gestures.startFrameDrag(run.eventOf(frameElement, { clientX: 120, clientY: 100 }), frame);
  assert.deepEqual(run.selectArtboard, ["frame-1"], "a reader press selects the artboard");
  assert.equal(run.stopCalls.length, 1, "the reader press stops before the stage marquee");
  assert.deepEqual(run.captures, [], "a reader never captures a pointer for a frame drag");
  run.gestures.onFramePointerMove(run.eventOf(frameElement, { clientX: 160, clientY: 140 }));
  run.gestures.onFramePointerUp(run.eventOf(frameElement, { clientX: 160, clientY: 140 }));
  assert.equal(run.updates.length, 0, "a reader press never publishes a scene");
  assert.equal(run.commits.length, 0, "a reader press never records history");
  assert.equal(run.holds(), 0);
  assert.equal(run.releases(), 0);
});

test("the interior comment shortcut answers only with comment creation permission and the physical key", () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  globals.HTMLElement = class {};
  globals.window = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener);
    },
  };
  let comments = 0;
  const props = { enabled: true, onComment: () => (comments += 1) };
  const Harness = (given: typeof props) => {
    useInteriorCommentShortcut(given);
    return null;
  };
  canvasHookRuntime.mount(Harness, props);
  assert.equal(listeners.get("keydown")?.size, 1, "the shortcut registers one key listener");
  const dispatch = (patch: Record<string, unknown>) => {
    const event = {
      defaultPrevented: false,
      isComposing: false,
      metaKey: false,
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      code: "KeyM",
      key: "µ",
      target: null,
      preventDefault: () => {},
      ...patch,
    };
    for (const listener of listeners.get("keydown") ?? []) listener(event);
  };
  dispatch({});
  assert.equal(comments, 1, "Ctrl+Alt+M comments when permission is granted");
  dispatch({ code: "KeyK" });
  dispatch({ defaultPrevented: true });
  dispatch({ isComposing: true });
  dispatch({ shiftKey: true });
  dispatch({ metaKey: false, ctrlKey: false });
  assert.equal(comments, 1, "other keys and cancelled events never comment");
  canvasHookRuntime.props = { enabled: false, onComment: () => (comments += 1) };
  canvasHookRuntime.render();
  assert.equal(listeners.get("keydown")?.size, 0, "without permission the shortcut holds no key listener");
  dispatch({});
  assert.equal(comments, 1);
});

test("an interior draft blocks the pick notice and the scene picker while it is composing", () => {
  assert.equal(
    canvasPickNoticeShownOf({ selecting: true, sceneDraft: false, interiorComposing: true }),
    false,
    "the pick pill hides while an interior composer is open",
  );
  assert.equal(
    canvasPickNoticeShownOf({ selecting: true, sceneDraft: false, interiorComposing: false }),
    true,
    "the pick pill shows when nothing is composing",
  );
  assert.equal(
    canvasPickNoticeShownOf({ selecting: true, sceneDraft: true, interiorComposing: false }),
    false,
    "the pick pill also hides behind a scene draft",
  );
  assert.equal(
    canvasCommentPickAllowedOf({
      selecting: true,
      canComment: true,
      sceneDraft: false,
      interiorComposing: true,
    }),
    false,
    "a scene frame never starts a second draft while the interior composer is open",
  );
  assert.equal(
    canvasCommentPickAllowedOf({
      selecting: true,
      canComment: false,
      sceneDraft: false,
      interiorComposing: false,
    }),
    false,
    "choosing a comment point needs comment creation permission",
  );
  assert.equal(
    canvasCommentPickAllowedOf({
      selecting: true,
      canComment: true,
      sceneDraft: false,
      interiorComposing: false,
    }),
    true,
    "a permitted picker works when no composer is open",
  );
});

type ExportView = {
  readonly interior: ReturnType<SessionModule["useInteriorSession"]>;
  readonly exporter: ReturnType<ExportModule["useArtboardExport"]>;
};

const ARTIFACT = "design-1";
const REVISION_OLD = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";

const frameOf = (id: string, html: string): SceneFrame =>
  ({
    id,
    name: id,
    x: 0,
    y: 0,
    w: 390,
    h: 320,
    page: "page-1",
    html,
    mode: "fixed",
  }) as unknown as SceneFrame;

const snapshotOf = (digest: string) => ({
  digest,
  root: {
    id: "0",
    tag: "body",
    box: { x: 0, y: 0, width: 390, height: 320 },
    styles: {},
    children: [{ id: "1", tag: "p", styles: {} }],
  },
});

const mountExport = (props: {
  readonly frame: SceneFrame;
  readonly interiorKey: string;
  readonly published: boolean;
  readonly revision: string | null;
  readonly sourceKey?: string;
}) => {
  const Harness = (given: typeof props): ExportView => {
    const interior = useInteriorSession({
      interiorKey: given.interiorKey,
      frame: given.frame,
      artboardView: { frameId: given.frame.id, pageId: "page-1" },
      interaction: null,
      writesSettled: true,
    });
    const exporter = useArtboardExport({
      artifactId: ARTIFACT,
      documentTitle: "Doc",
      publishedArtboards: given.published,
      publishedRevision: given.revision,
      sourceKey: given.sourceKey ?? given.interiorKey,
      interior,
    });
    return { interior, exporter };
  };
  canvasHookRuntime.mount(Harness, props);
  const view = () => canvasHookRuntime.value as ExportView;
  const rerender = (next: typeof props) => {
    canvasHookRuntime.props = next;
    canvasHookRuntime.render();
  };
  const snapshot = () => {
    let requestId: string | null = null;
    view().interior.interiorChannel.current = {
      snapshot: (id: string) => {
        requestId = id;
      },
    };
    view().interior.requestInteriorSnapshot();
    assert.notEqual(requestId, null, "the session asks its bridge for a snapshot");
    view().interior.onInteriorReply({
      kind: "snapshot",
      requestId,
      snapshot: snapshotOf("digest-1"),
    });
  };
  return { view, rerender, snapshot };
};

type ExportDom = {
  readonly saves: string[];
  readonly imageSources: string[];
  readonly releaseRaster: () => void;
  readonly restore: () => void;
};

const withExportDom = (options: { readonly deferRaster?: boolean } = {}): ExportDom => {
  const urlClass = globalThis.URL as unknown as {
    createObjectURL?: unknown;
    revokeObjectURL?: unknown;
  };
  const prev = {
    DOMParser: globals.DOMParser,
    XMLSerializer: globals.XMLSerializer,
    Image: globals.Image,
    document: globals.document,
    createObjectURL: urlClass.createObjectURL,
    revokeObjectURL: urlClass.revokeObjectURL,
  };
  const saves: string[] = [];
  const imageSources: string[] = [];
  const waiters: (() => void)[] = [];
  let rasterReleased = false;
  const anchor = {
    href: "",
    download: "",
    rel: "",
    click() {
      saves.push(this.download);
    },
    remove() {},
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage() {} }),
    toBlob: (callback: (blob: Blob | null) => void) => callback(new Blob(["png"], { type: "image/png" })),
  };
  globals.DOMParser = class {
    parseFromString() {
      return {
        body: { childNodes: [], style: [] },
        querySelectorAll: () => [],
        createElement: () => ({ appendChild() {} }),
        importNode: (node: unknown) => node,
      };
    }
  };
  globals.XMLSerializer = class {
    serializeToString() {
      return "<div></div>";
    }
  };
  globals.Image = class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) {
      imageSources.push(value);
      const fire = () => this.onload?.();
      if (rasterReleased) queueMicrotask(fire);
      else waiters.push(fire);
    }
  };
  globals.document = {
    createElement: (tag: string) => (tag === "a" ? anchor : tag === "canvas" ? canvas : {}),
    body: { appendChild() {} },
  };
  urlClass.createObjectURL = () => "blob:export";
  urlClass.revokeObjectURL = () => {};
  if (options.deferRaster !== true) {
    rasterReleased = true;
  }
  return {
    saves,
    imageSources,
    releaseRaster: () => {
      rasterReleased = true;
      for (const fire of waiters.splice(0)) queueMicrotask(fire);
    },
    restore: () => {
      globals.DOMParser = prev.DOMParser;
      globals.XMLSerializer = prev.XMLSerializer;
      globals.Image = prev.Image;
      globals.document = prev.document;
      if (prev.createObjectURL !== undefined) urlClass.createObjectURL = prev.createObjectURL;
      if (prev.revokeObjectURL !== undefined) urlClass.revokeObjectURL = prev.revokeObjectURL;
    },
  };
};

const pickResponse = (html = "<!doctype html><html><body><p>One</p></body></html>") =>
  new Response(
    JSON.stringify({
      frameId: "frame-1",
      revisionId: REVISION_OLD,
      htmlSha256: "a".repeat(64),
      nonce: "nonce-1",
      html,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

const errorResponse = () =>
  new Response(JSON.stringify({ error: "not_found" }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });

test("read-only export asks for the published revision and never fetches the draft", async () => {
  const frame = frameOf("frame-1", "<!doctype html><html><body><p>Hi</p></body></html>");
  const run = mountExport({ frame, interiorKey: "frame-1:a", published: true, revision: REVISION_OLD });
  run.snapshot();
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return errorResponse();
  }) as typeof fetch;
  await run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.deepEqual(
    calls,
    [`/api/artifacts/${ARTIFACT}/published/frames/frame-1/pick?revision=${REVISION_OLD}`],
    "a reader or old version fetches the displayed published revision",
  );
  assert.equal(
    calls.some((url) => !url.includes("/published/frames/")),
    false,
    "the viewer never fetches the draft pick",
  );
  assert.equal(run.view().interior.interiorExport.error, ARTBOARD_EXPORT_FAILED);
});

test("draft export ignores the published revision while an editor works live", async () => {
  const frame = frameOf("frame-2", "<!doctype html><html><body><p>Draft</p></body></html>");
  const run = mountExport({ frame, interiorKey: "frame-2:d", published: false, revision: REVISION_OLD });
  run.snapshot();
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return errorResponse();
  }) as typeof fetch;
  await run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.deepEqual(calls, [`/api/artifacts/${ARTIFACT}/frames/frame-2/pick`]);
});

test("frame changes clear export pending and error and ignore the stale answer", async () => {
  const first = frameOf("frame-1", "<!doctype html><html><body><p>One</p></body></html>");
  const second = frameOf("frame-2", "<!doctype html><html><body><p>Two</p></body></html>");
  const third = frameOf("frame-3", "<!doctype html><html><body><p>Three</p></body></html>");
  const one = { frame: first, interiorKey: "frame-1:1", published: true, revision: REVISION_OLD };
  const two = { frame: second, interiorKey: "frame-2:2", published: true, revision: REVISION_OLD };
  const three = { frame: third, interiorKey: "frame-3:3", published: true, revision: REVISION_OLD };
  const run = mountExport(one);
  run.snapshot();
  globalThis.fetch = (async () => errorResponse()) as typeof fetch;
  await run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.equal(run.view().interior.interiorExport.error, ARTBOARD_EXPORT_FAILED);
  run.rerender(two);
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });

  run.snapshot();
  let release: (() => void) | null = null;
  const pendingCalls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    pendingCalls.push(String(input));
    return new Promise<Response>((resolve) => {
      release = () => resolve(errorResponse());
    });
  }) as typeof fetch;
  const pending = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.equal(run.view().interior.interiorExport.pending, true, "the export reports progress while it waits");
  assert.equal(pendingCalls.length, 1);
  run.rerender(three);
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
  if (release === null) throw new Error("the export request was never sent");
  (release as () => void)();
  await pending;
  assert.deepEqual(
    run.view().interior.interiorExport,
    { pending: false, notice: null, error: null },
    "the stale answer never writes feedback for the frame the person left",
  );
  assert.equal(pendingCalls.length, 1, "changing frames does not fetch again by itself");
});

test("an unpinned reader uses the displayed published revision and refuses an unpinned latest request", async () => {
  const frame = frameOf("frame-1", "<!doctype html><html><body><p>Viewed</p></body></html>");
  const displayed = mountExport({
    frame,
    interiorKey: "frame-1:view",
    sourceKey: "frame-1:view",
    published: true,
    revision: REVISION_OLD,
  });
  displayed.snapshot();
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return errorResponse();
  }) as typeof fetch;
  await displayed.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.deepEqual(calls, [`/api/artifacts/${ARTIFACT}/published/frames/frame-1/pick?revision=${REVISION_OLD}`]);
  assert.equal(
    calls.some((url) => !url.includes("/published/frames/")),
    false,
    "an unpinned route never falls back to the draft picker",
  );

  const pinnedMissing = mountExport({
    frame,
    interiorKey: "frame-1:missing",
    sourceKey: "frame-1:missing",
    published: true,
    revision: null,
  });
  pinnedMissing.snapshot();
  const refusedCalls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    refusedCalls.push(String(input));
    return errorResponse();
  }) as typeof fetch;
  await pinnedMissing.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.deepEqual(refusedCalls, [], "a published export without a displayed revision never fetches unpinned latest");
  assert.equal(pinnedMissing.view().interior.interiorExport.error, ARTBOARD_EXPORT_FAILED);
});

test("same-id source changes, leaving and returning, and unmount invalidate stale exports", async () => {
  const first = frameOf("frame-a", "<!doctype html><html><body><p>One</p></body></html>");
  const changed = frameOf("frame-a", "<!doctype html><html><body><p>Two</p></body></html>");
  const other = frameOf("frame-b", "<!doctype html><html><body><p>Other</p></body></html>");
  const one = {
    frame: first,
    interiorKey: "frame-a:1",
    sourceKey: "frame-a:1",
    published: true,
    revision: REVISION_OLD,
  };
  const two = {
    frame: changed,
    interiorKey: "frame-a:2",
    sourceKey: "frame-a:2",
    published: true,
    revision: REVISION_OLD,
  };
  const elsewhere = {
    frame: other,
    interiorKey: "frame-b:1",
    sourceKey: "frame-b:1",
    published: true,
    revision: REVISION_OLD,
  };
  const run = mountExport(one);
  run.snapshot();
  let release: (() => void) | null = null;
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return new Promise<Response>((resolve) => {
      release = () => resolve(errorResponse());
    });
  }) as typeof fetch;
  const pending = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.equal(run.view().interior.interiorExport.pending, true);
  run.rerender(two);
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
  if (release === null) throw new Error("the export request was never sent");
  const resolveFirst = release as () => void;
  resolveFirst();
  await pending;
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
  assert.equal(calls.length, 1);

  run.rerender(one);
  run.snapshot();
  let releaseReturn: (() => void) | null = null;
  const returnCalls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    returnCalls.push(String(input));
    return new Promise<Response>((resolve) => {
      releaseReturn = () => resolve(errorResponse());
    });
  }) as typeof fetch;
  const pendingReturn = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.equal(run.view().interior.interiorExport.pending, true);
  run.rerender(elsewhere);
  run.rerender(one);
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
  if (releaseReturn === null) throw new Error("the return export request was never sent");
  (releaseReturn as () => void)();
  await pendingReturn;
  assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
  assert.equal(returnCalls.length, 1);

  const unmountCalls: { readonly pending: boolean; readonly error: string | null }[] = [];
  const snapshot = snapshotOf("unmount-digest");
  const fakeInterior = {
    artboardFrame: first,
    interiorSnapshot: snapshot,
    interiorSnapshotFrame: "frame-a",
    interiorSnapshotRef: { current: snapshot },
    interiorSelection: null,
    interiorView: { current: { frameId: "frame-a", pageId: "page-1" } },
    setInteriorExport: (state: { readonly pending: boolean; readonly error: string | null }) => {
      unmountCalls.push(state);
    },
  };
  let releaseUnmount: (() => void) | null = null;
  globalThis.fetch = (async () =>
    new Promise<Response>((resolve) => {
      releaseUnmount = () => resolve(errorResponse());
    })) as typeof fetch;
  const UnmountHarness = () =>
    useArtboardExport({
      artifactId: ARTIFACT,
      documentTitle: "Doc",
      publishedArtboards: true,
      publishedRevision: REVISION_OLD,
      sourceKey: "frame-a:1",
      interior: fakeInterior as never,
    });
  canvasHookRuntime.unmount();
  canvasHookRuntime.mount(UnmountHarness, {});
  const exporter = canvasHookRuntime.value as {
    readonly runInteriorExport: (request: { readonly target: "artboard"; readonly scale: 2 }) => Promise<void>;
  };
  const unmountedExport = exporter.runInteriorExport({ target: "artboard", scale: 2 });
  assert.equal(unmountCalls.length, 1);
  assert.equal(unmountCalls[0]?.pending, true);
  canvasHookRuntime.unmount();
  if (releaseUnmount === null) throw new Error("the unmount export request was never sent");
  (releaseUnmount as () => void)();
  await unmountedExport;
  assert.equal(unmountCalls.length, 1, "an unmounted exporter never publishes a late result");
});

test("the interior snapshot marker is cleared on a body hit and reacquisition needs a matching snapshot", () => {
  const frame = frameOf("frame-1", "<!doctype html><html><body><p>Hi</p></body></html>");
  const props = {
    interiorKey: "frame-1:snapshot",
    frame,
    artboardView: { frameId: "frame-1", pageId: "page-1" },
    interaction: null,
    writesSettled: true,
  };
  const Harness = (given: typeof props) => useInteriorSession(given);
  canvasHookRuntime.unmount();
  canvasHookRuntime.mount(Harness, props);
  const view = () => canvasHookRuntime.value as ReturnType<SessionModule["useInteriorSession"]>;
  let snapshotRequest: string | null = null;
  let selectRequest: string | null = null;
  view().interiorChannel.current = {
    snapshot: (id: string) => {
      snapshotRequest = id;
    },
    hitTest: (id: string) => {
      selectRequest = id;
    },
  };
  view().requestInteriorSnapshot();
  assert.notEqual(snapshotRequest, null);
  view().onInteriorReply({ kind: "snapshot", requestId: snapshotRequest, snapshot: snapshotOf("digest-a") });
  assert.equal(view().interiorSnapshotFrame, "frame-1");
  assert.notEqual(view().interiorSnapshot, null);
  assert.equal(
    interiorSnapshotMissingOf({
      frameId: "frame-1",
      snapshotFrame: view().interiorSnapshotFrame,
      snapshot: view().interiorSnapshot,
    }),
    false,
  );
  view().requestInteriorHit("select", { x: 10, y: 10 });
  assert.notEqual(selectRequest, null);
  view().onInteriorReply({ kind: "hit", requestId: selectRequest, hit: null });
  assert.equal(view().interiorSnapshot, null);
  assert.equal(view().interiorSnapshotFrame, null, "the frame marker clears with the snapshot");
  assert.equal(
    interiorSnapshotMissingOf({ frameId: "frame-1", snapshotFrame: "frame-1", snapshot: null }),
    true,
    "a missing snapshot under the same frame marker still requests a new snapshot",
  );
  assert.equal(interiorSnapshotMissingOf({ frameId: "frame-1", snapshotFrame: "frame-2", snapshot: null }), true);
});

test("arrange narrows with the edit lock while preserving an existing blocked reason", () => {
  assert.deepEqual(canvasArrangeOf({ kind: "enabled" }, false), { kind: "enabled" });
  assert.deepEqual(canvasArrangeOf({ kind: "enabled" }, true), {
    kind: "blocked",
    reason: "This design is read only",
  });
  assert.deepEqual(canvasArrangeOf({ kind: "blocked", reason: "You’re viewing an old version" }, true), {
    kind: "blocked",
    reason: "You’re viewing an old version",
  });
});

test("a refreshed snapshot cancels a slow export and a retry saves the current one", async () => {
  const frame = frameOf("frame-1", "<!doctype html><html><body><p>One</p></body></html>");
  const props = { frame, interiorKey: "frame-1:source", sourceKey: "frame-1:source", published: false, revision: null };
  const run = mountExport(props);
  run.snapshot();
  const dom = withExportDom();
  try {
    let releaseFetch: (() => void) | null = null;
    const calls: string[] = [];
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input));
      if (calls.length === 1)
        return new Promise<Response>((resolve) => {
          releaseFetch = () => resolve(pickResponse());
        });
      return pickResponse();
    }) as typeof fetch;
    const pending = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
    assert.equal(run.view().interior.interiorExport.pending, true);
    run.snapshot();
    assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
    if (releaseFetch === null) throw new Error("the first export request was never sent");
    (releaseFetch as () => void)();
    await pending;
    assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
    assert.deepEqual(dom.saves, [], "the superseded fetch never downloads");

    await run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
    assert.equal(dom.saves.length, 1, "a retry with the refreshed snapshot saves once");
    assert.equal(run.view().interior.interiorExport.pending, false);
    assert.match(run.view().interior.interiorExport.notice ?? "", /^Saved .+\.png\.$/);
    assert.equal(calls.length, 2);
  } finally {
    dom.restore();
  }
});

test("a same-frame reselection during rasterization cancels before the download side effect", async () => {
  const frame = frameOf("frame-1", "<!doctype html><html><body><p>One</p></body></html>");
  const props = { frame, interiorKey: "frame-1:source", sourceKey: "frame-1:source", published: false, revision: null };
  const run = mountExport(props);
  run.snapshot();
  const dom = withExportDom({ deferRaster: true });
  try {
    globalThis.fetch = (async () => pickResponse()) as typeof fetch;
    const pending = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
    for (let step = 0; step < 50 && dom.imageSources.length === 0; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.equal(dom.imageSources.length, 1, "rasterization started");
    assert.equal(run.view().interior.interiorExport.pending, true);
    run.view().interior.setInteriorSelection({
      frameId: "frame-1",
      pageId: "page-1",
      hit: { id: "node-1", tag: "div", box: { x: 0, y: 0, width: 100, height: 50 } },
    });
    assert.deepEqual(run.view().interior.interiorExport, { pending: false, notice: null, error: null });
    dom.releaseRaster();
    await pending;
    assert.deepEqual(dom.saves, [], "the stale rasterization never clicks the download link");

    run.view().interior.setInteriorSelection(null);
    const retry = run.view().exporter.runInteriorExport({ target: "artboard", scale: 2 });
    for (let step = 0; step < 50 && dom.imageSources.length < 2; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    dom.releaseRaster();
    await retry;
    assert.equal(dom.saves.length, 1, "a later retry saves the current target");
    assert.equal(run.view().interior.interiorExport.pending, false);
  } finally {
    dom.restore();
  }
});

test("preview and interior identities distinguish equal-length replacements, overrides, system and revision", () => {
  const htmlOne = "<!doctype html><p>One</p>";
  const htmlTwo = "<!doctype html><p>Two</p>";
  const one = frameOf("frame-1", htmlOne);
  const two = frameOf("frame-1", htmlTwo);
  assert.equal(htmlOne.length, htmlTwo.length);
  assert.notEqual(artboardPreviewKeyOf("design-1", one, "sys-a"), artboardPreviewKeyOf("design-1", two, "sys-a"));
  assert.notEqual(artboardPreviewKeyOf("design-1", one, "sys-a"), artboardPreviewKeyOf("design-1", one, "sys-b"));
  assert.notEqual(
    artboardPreviewKeyOf("design-1", one, "sys-a", REVISION_OLD),
    artboardPreviewKeyOf("design-1", one, "sys-a", null),
  );
  const overridden = { ...one, overrides: { htmlDigest: "b".repeat(64), entries: [] } } as unknown as SceneFrame;
  assert.notEqual(
    artboardPreviewKeyOf("design-1", one, "sys-a"),
    artboardPreviewKeyOf("design-1", overridden, "sys-a"),
  );
});

test("the shared artboard selection command opens the inspector only for an inline artboard", () => {
  const scene: Scene = {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        id: "frame-1",
        name: "Board",
        x: 0,
        y: 0,
        w: 400,
        h: 300,
        page: "page-1",
        html: "<!doctype html><html><body><p>Hi</p></body></html>",
        mode: "fixed",
        nodes: [],
      },
      {
        id: "node-frame",
        name: "Node frame",
        x: 500,
        y: 0,
        w: 300,
        h: 200,
        page: "page-1",
        nodes: [{ id: "node-1", type: "rect", x: 10, y: 10, w: 40, h: 40, fill: "#000000" }],
      },
    ],
    nodes: [],
  };
  const calls: string[] = [];
  const select = artboardSelectionCommandOf({
    scene,
    showFrame: (id: string) => calls.push(`show:${id}`),
    clearInteriorSelection: () => calls.push("clear-selection"),
    stopInteriorText: () => calls.push("stop-text"),
    setArtboardSelected: (id: string) => calls.push(`artboard:${id}`),
    setInspectorClosedFor: () => calls.push("closed-for"),
    setInteraction: () => calls.push("interaction"),
    freezeView: () => calls.push("freeze"),
    openInspector: () => calls.push("inspector"),
  });
  select("frame-1");
  assert.deepEqual(calls, [
    "show:frame-1",
    "clear-selection",
    "stop-text",
    "artboard:frame-1",
    "closed-for",
    "interaction",
    "freeze",
    "inspector",
  ]);
  calls.length = 0;
  select("node-frame");
  assert.deepEqual(calls, [
    "show:node-frame",
    "clear-selection",
    "stop-text",
    "artboard:node-frame",
    "closed-for",
    "interaction",
    "freeze",
  ]);
  assert.equal(calls.includes("inspector"), false, "a node frame has no artboard inspector");
});

test("published export uses the displayed revision instead of the route revision or latest", () => {
  assert.equal(
    publishedExportRevisionOf({ publishedArtboards: true, displayedRevisionId: REVISION_OLD }),
    REVISION_OLD,
    "a revision-free viewer still pins export to the displayed published revision",
  );
  assert.equal(
    publishedExportRevisionOf({
      publishedArtboards: true,
      displayedRevisionId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
    }),
    "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
  );
  assert.equal(
    publishedExportRevisionOf({ publishedArtboards: false, displayedRevisionId: REVISION_OLD }),
    null,
    "a draft editor never exports a published revision",
  );
  assert.equal(publishedExportRevisionOf({ publishedArtboards: true, displayedRevisionId: null }), null);
});

test("double click starts a text edit only with the select tool on a writable canvas", () => {
  assert.equal(frameDoubleClickStartsTextEditOf("select", false), true);
  assert.equal(frameDoubleClickStartsTextEditOf("select", true), false);
  assert.equal(frameDoubleClickStartsTextEditOf("pencil", false), false);
  assert.equal(frameDoubleClickStartsTextEditOf("artboard", false), false);
  assert.equal(frameDoubleClickStartsTextEditOf("hand", false), false);
});
