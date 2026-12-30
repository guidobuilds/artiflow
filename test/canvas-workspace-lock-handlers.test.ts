import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene, type SceneFrame, type SceneNode } from "@artiflow/domain/scene";

import { ARTBOARD_LOCKED_REASON } from "../apps/dashboard/src/canvas/canvas-lock.ts";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

const { useSceneActions } = await canvasModule<{ useSceneActions: (props: unknown) => Actions }>(
  "hooks/useSceneActions.ts",
);
const { useCanvasShortcuts } = await canvasModule<{ useCanvasShortcuts: (props: unknown) => void }>(
  "hooks/useCanvasShortcuts.ts",
);
const { useStageGestures } = await canvasModule<{ useStageGestures: (props: unknown) => Gestures }>(
  "hooks/useStageGestures.ts",
);
const { useInteriorPointer } = await canvasModule<{ useInteriorPointer: (props: unknown) => Pointer }>(
  "hooks/useInteriorPointer.ts",
);
const { useInteriorSession } = await canvasModule<{ useInteriorSession: (props: unknown) => Session }>(
  "hooks/useInteriorSession.ts",
);
const { useInteriorEdits } = await canvasModule<{ useInteriorEdits: (props: unknown) => InteriorEdits }>(
  "hooks/useInteriorEdits.ts",
);
const { useLayerDrag } = await canvasModule<{ useLayerDrag: (props: unknown) => LayerDrag }>("hooks/useLayerDrag.ts");

type Actions = {
  readonly add: (kind: "text" | "rect") => void;
  readonly removeSelected: () => void;
  readonly bringSelectedToFront: () => void;
  readonly sendSelectedToBack: () => void;
  readonly assignSelectionToPage: (id: string, frameId?: string | null) => void;
  readonly toggleFrameLock: (frameId?: string | null) => void;
};

type Gestures = {
  readonly startDrag: (event: unknown, node: SceneNode, mode: "move" | "width" | "height" | "both") => void;
  readonly onPointerMove: (event: unknown) => void;
  readonly endDrag: (event: unknown) => void;
  readonly startFrameDrag: (event: unknown, entry: SceneFrame) => void;
  readonly onFramePointerMove: (event: unknown) => void;
  readonly onFramePointerUp: (event: unknown) => void;
  readonly startStageGesture: (event: unknown) => void;
  readonly nodeDragged: { current: boolean };
};

type Pointer = {
  readonly startInteriorPress: (event: unknown, entry: SceneFrame) => void;
  readonly selectInteriorAtPress: () => void;
  readonly startTextEditAt: (event: unknown, entry: SceneFrame) => void;
  readonly startInteriorElementDrag: (event: unknown, entry: SceneFrame) => boolean;
  readonly moveInteriorElement: (event: unknown) => boolean;
  readonly endInteriorElementDrag: (event: unknown) => boolean;
};

type Session = {
  readonly interiorChannel: { current: unknown };
  readonly interiorSelection: unknown;
  readonly interiorSnapshot: unknown;
  readonly interiorPatchPending: unknown;
  readonly propertyEdits: {
    readonly hold: (field: string, save: () => void) => void;
    readonly flush: () => void;
  };
  readonly requestInteriorSnapshot: () => void;
  readonly requestInteriorPatch: (
    target: { frameId: string; nodeId: string; name: string },
    ops: readonly unknown[],
  ) => void;
  readonly requestInteriorStyle: (target: { frameId: string; nodeId: string; name: string }, style: unknown) => void;
  readonly requestInteriorMove: (request: unknown) => void;
  readonly beginTextEdit: (hit: unknown) => void;
  readonly onInteriorReply: (reply: unknown) => void;
};

type InteriorEdits = {
  readonly applyInteriorInsert: (kind: "text") => void;
  readonly applyInteriorStructure: (op: "duplicate" | "remove") => void;
};

type LayerDrag = {
  readonly layerDragged: { current: boolean };
  readonly startLayerDrag: (event: unknown, id: string) => void;
  readonly onLayerDragMove: (event: unknown) => void;
  readonly endLayerDrag: (event: unknown) => void;
};

const globals = globalThis as unknown as Record<string, unknown>;
const realWindow = globals.window;
const realHTMLElement = globals.HTMLElement;

afterEach(() => {
  canvasHookRuntime.unmount();
  globals.window = realWindow;
  globals.HTMLElement = realHTMLElement;
});

const frame = (id: string, locked: boolean): SceneFrame =>
  ({
    id,
    page: "page-1",
    name: id,
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    locked,
    nodes: [
      { id: `${id}-n1`, type: "rect", x: 20, y: 20, w: 60, h: 40, fill: "#000000" },
      { id: `${id}-n2`, type: "rect", x: 100, y: 20, w: 60, h: 40, fill: "#000000" },
    ],
  }) as SceneFrame;

const sceneOf = (options: { locked?: boolean } = {}): Scene => {
  const locked = options.locked ?? true;
  return {
    formatVersion: SCENE_FORMAT_VERSION,
    pages: [{ id: "page-1", name: "Page 1" }],
    frames: [
      {
        ...frame("frame-1", locked),
        id: "frame-1",
        nodes: [
          { id: "n1", type: "rect", x: 20, y: 20, w: 60, h: 40, fill: "#000000" },
          { id: "n2", type: "rect", x: 100, y: 20, w: 60, h: 40, fill: "#000000" },
        ],
      },
    ],
    nodes: [{ id: "loose", type: "rect", x: 500, y: 500, w: 20, h: 20, fill: "#ffffff" }],
  } as unknown as Scene;
};

test("scene actions send nothing for a locked frame and still toggle its lock", () => {
  const scene = sceneOf();
  const locked = sceneOf({ locked: true });
  const edits: Scene[] = [];
  const notices: string[] = [];
  const props = {
    setActivePage: () => {},
    setSelected: () => {},
    setArtboardSelected: () => {},
    scene,
    pages: scene.pages ?? [],
    setActiveFrame: () => {},
    editScene: (next: Scene) => edits.push(next),
    page: scene.pages?.[0] ?? null,
    frame: scene.frames[0] ?? null,
    selected: ["n1"],
    readOnly: false,
    sceneWrites: true,
    session: { current: { state: { scene: locked } } },
    endTextEdit: () => {},
    frames: scene.frames,
    activeFrame: "frame-1",
    leaveTarget: () => {},
    onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
  };
  canvasHookRuntime.mount(((given: unknown) => useSceneActions(given)) as never, props);
  const actions = canvasHookRuntime.value as Actions;
  actions.add("rect");
  actions.removeSelected();
  actions.bringSelectedToFront();
  actions.sendSelectedToBack();
  actions.assignSelectionToPage("page-1", "frame-1");
  assert.equal(edits.length, 0, "no locked action sends a scene");
  assert.equal(notices.length, 5, "each blocked action tells the person");
  assert.deepEqual(new Set(notices), new Set([ARTBOARD_LOCKED_REASON]));
  actions.toggleFrameLock("frame-1");
  assert.equal(edits.length, 1, "toggling the lock stays available");
  assert.equal(edits[0]?.frames[0]?.locked, false);
});

const listenersOf = () => {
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
  const press = (patch: Record<string, unknown>) => {
    const event = {
      defaultPrevented: false,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      key: "",
      target: null,
      preventDefault: () => {},
      ...patch,
    };
    for (const listener of listeners.get("keydown") ?? []) listener(event);
  };
  return { listeners, press };
};

test("shortcuts send nothing for locked nodes and interior elements", () => {
  const scene = sceneOf();
  const { press } = listenersOf();
  const edits: Scene[] = [];
  const notices: string[] = [];
  let duplicated = 0;
  let removed = 0;
  const moves: unknown[] = [];
  let snapshots = 0;
  let selectedCleared = 0;
  const interiorSelection = {
    frameId: "frame-1",
    pageId: "page-1",
    hit: { id: "0/1", ancestors: ["0"], tag: "p", box: { x: 0, y: 0, width: 10, height: 10 } },
  };
  const props = {
    enabled: true,
    selected: ["n1"],
    readOnly: false,
    sceneWrites: true,
    scene,
    session: { current: { state: { scene } } },
    interiorSelection,
    interiorSnapshotRef: { current: null },
    interiorStructureRef: {
      current: (op: string) => {
        if (op === "duplicate") duplicated += 1;
        else removed += 1;
      },
    },
    stepFrame: () => {},
    editScene: (next: Scene) => edits.push(next),
    endTextEdit: () => {},
    redo: () => {},
    undo: () => {},
    requestInteriorMove: (request: unknown) => moves.push(request),
    requestInteriorSnapshot: () => {
      snapshots += 1;
    },
    setInteriorMoveRefusal: () => {},
    setSelected: () => {
      selectedCleared += 1;
    },
    onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
  };
  canvasHookRuntime.mount(((given: unknown) => useCanvasShortcuts(given)) as never, props);
  press({ metaKey: true, key: "d" });
  press({ altKey: true, key: "ArrowUp" });
  press({ key: "Delete" });
  assert.equal(duplicated, 0, "duplicate is blocked");
  assert.equal(moves.length, 0, "interior move is blocked");
  assert.equal(snapshots, 0, "a locked interior move does not even ask for a snapshot");
  assert.equal(removed, 0, "interior remove is blocked");
  assert.equal(notices.length, 3);

  canvasHookRuntime.props = { ...props, interiorSelection: null };
  canvasHookRuntime.render();
  press({ key: "Delete" });
  press({ key: "Backspace" });
  press({ altKey: true, key: "ArrowDown" });
  assert.deepEqual(edits, [], "locked selected nodes never reach editScene");
  assert.equal(selectedCleared, 0, "a blocked delete keeps the selection");
  assert.equal(notices.length, 6);
});

const mountGestures = (input: {
  scene: Scene;
  selected?: string[];
  artboardSelected?: string | null;
  interior?: Record<string, unknown>;
  readOnly?: boolean;
  allowEdits?: boolean;
  sceneWrites?: boolean;
}) => {
  const scene = input.scene;
  const activeFrame = scene.frames[0] as SceneFrame;
  const selected = input.selected ?? [];
  const updates: Scene[] = [];
  const commits: Scene[] = [];
  const setSelected: unknown[] = [];
  const selectArtboard: string[] = [];
  const notices: string[] = [];
  const captures: number[] = [];
  const captured = new Set<number>();
  const elements = new Map<string, unknown>();
  const elementOf = (id: string) => {
    let element = elements.get(id);
    if (element === undefined) {
      element = {
        style: { transform: "", width: "", height: "" },
        setPointerCapture: (pointerId: number) => {
          captures.push(pointerId);
          captured.add(pointerId);
        },
        hasPointerCapture: (pointerId: number) => captured.has(pointerId),
        releasePointerCapture: (pointerId: number) => captured.delete(pointerId),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
      };
      elements.set(id, element);
    }
    return element;
  };
  for (const id of ["frame-1", "n1", "n2"]) elementOf(id);
  const stage = {
    current: {
      querySelector: (selector: string) => {
        const match = /\[data-(?:frame-id|node-id)="([^"]+)"\]/.exec(selector);
        return match === null ? null : (elements.get(match[1] ?? "") ?? null);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
    },
  };
  const interior = {
    artboardFrame: activeFrame,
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
    ...input.interior,
  };
  const props = {
    stage,
    scale: 1,
    placementOf: () => ({ x: 0, y: 0 }),
    view: { x: 0, y: 0 },
    layout: { placements: [{ frameId: "frame-1", x: 0, y: 0 }], width: 400, height: 300, origin: { x: 0, y: 0 } },
    visibleNotes: [],
    frame: activeFrame,
    readOnly: input.readOnly ?? false,
    allowEdits: input.allowEdits ?? true,
    sceneWrites: input.sceneWrites ?? true,
    endTextEdit: () => {},
    isSelected: (id: string) => selected.includes(id),
    selected,
    setSelected: (next: unknown) => setSelected.push(next),
    session: { current: { state: { scene }, hold: () => {}, release: () => {} } },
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
    onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
  };
  canvasHookRuntime.mount(((given: unknown) => useStageGestures(given)) as never, props);
  const eventOf = (element: unknown, patch: Record<string, unknown> = {}) => ({
    button: 0,
    pointerId: 1,
    clientX: 10,
    clientY: 10,
    currentTarget: element,
    stopPropagation: () => {},
    preventDefault: () => {},
    ...patch,
  });
  return {
    gestures: canvasHookRuntime.value as Gestures,
    frame: activeFrame,
    scene,
    eventOf,
    elementOf,
    updates,
    commits,
    setSelected,
    selectArtboard,
    notices,
    captures,
  };
};

test("locked node drags, resizes and frame drags are silent until the drag threshold", () => {
  const scene = sceneOf();
  const run = mountGestures({ scene, selected: [] });
  const node = run.scene.frames[0]?.nodes[0] as SceneNode;
  run.gestures.startDrag(run.eventOf(run.elementOf("n1"), { clientX: 10, clientY: 10 }), node, "move");
  assert.deepEqual(run.setSelected, [["n1"]], "a press still selects the node");
  assert.deepEqual(run.notices, [], "selecting on pointer down is silent");
  assert.deepEqual(run.updates, []);
  run.gestures.onPointerMove(run.eventOf(run.elementOf("n1"), { clientX: 11, clientY: 10 }));
  assert.deepEqual(run.notices, [], "moving under the threshold is still silent");
  run.gestures.onPointerMove(run.eventOf(run.elementOf("n1"), { clientX: 20, clientY: 10 }));
  assert.deepEqual(run.notices, [ARTBOARD_LOCKED_REASON], "crossing the threshold announces once");
  run.gestures.onPointerMove(run.eventOf(run.elementOf("n1"), { clientX: 30, clientY: 10 }));
  assert.equal(run.notices.length, 1, "the gesture announces once");
  run.gestures.endDrag(run.eventOf(run.elementOf("n1")));
  assert.deepEqual(run.updates, [], "a locked drag never moves anything");
  assert.deepEqual(run.commits, []);

  canvasHookRuntime.unmount();
  const resizeRun = mountGestures({ scene, selected: ["n1"] });
  resizeRun.gestures.startDrag(
    resizeRun.eventOf(resizeRun.elementOf("n1"), { clientX: 10, clientY: 10 }),
    node,
    "both",
  );
  assert.deepEqual(resizeRun.notices, [], "a resize handle press is silent");
  resizeRun.gestures.onPointerMove(resizeRun.eventOf(resizeRun.elementOf("n1"), { clientX: 20, clientY: 10 }));
  assert.deepEqual(resizeRun.notices, [ARTBOARD_LOCKED_REASON], "a resize attempt announces at the threshold");
  assert.deepEqual(resizeRun.updates, []);

  canvasHookRuntime.unmount();
  const frameRun = mountGestures({ scene, selected: [], artboardSelected: null });
  frameRun.gestures.startFrameDrag(
    frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 10, clientY: 10 }),
    frameRun.frame,
  );
  assert.deepEqual(frameRun.selectArtboard, ["frame-1"], "a press still selects the artboard");
  assert.deepEqual(frameRun.notices, [], "selecting the artboard is silent");
  assert.deepEqual(frameRun.updates, []);
  frameRun.gestures.onFramePointerMove(frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 11, clientY: 10 }));
  assert.deepEqual(frameRun.notices, [], "a small move is silent");
  frameRun.gestures.onFramePointerMove(frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 20, clientY: 10 }));
  assert.deepEqual(frameRun.notices, [ARTBOARD_LOCKED_REASON]);
  frameRun.gestures.onFramePointerMove(frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 30, clientY: 10 }));
  assert.equal(frameRun.notices.length, 1);
  frameRun.gestures.onFramePointerUp(frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 30, clientY: 10 }));
  assert.deepEqual(frameRun.updates, []);

  canvasHookRuntime.unmount();
  const groupRun = mountGestures({ scene, selected: ["n1", "n2"], artboardSelected: null });
  groupRun.gestures.startFrameDrag(
    groupRun.eventOf(groupRun.elementOf("frame-1"), { clientX: 70, clientY: 30 }),
    groupRun.frame,
  );
  assert.deepEqual(groupRun.notices, [], "a press inside a selected group is silent");
  assert.deepEqual(groupRun.setSelected, [["n1"]], "a locked press selects the node under the pointer");
  assert.deepEqual(groupRun.updates, []);
  groupRun.gestures.onFramePointerMove(groupRun.eventOf(groupRun.elementOf("frame-1"), { clientX: 71, clientY: 30 }));
  assert.deepEqual(groupRun.notices, []);
  groupRun.gestures.onFramePointerMove(groupRun.eventOf(groupRun.elementOf("frame-1"), { clientX: 80, clientY: 30 }));
  assert.deepEqual(groupRun.notices, [ARTBOARD_LOCKED_REASON]);
  groupRun.gestures.onFramePointerUp(groupRun.eventOf(groupRun.elementOf("frame-1"), { clientX: 80, clientY: 30 }));
  assert.deepEqual(groupRun.updates, []);

  canvasHookRuntime.unmount();
  const nodeRun = mountGestures({ scene, selected: ["n1", "n2"] });
  nodeRun.gestures.startDrag(nodeRun.eventOf(nodeRun.elementOf("n1"), { clientX: 10, clientY: 10 }), node, "move");
  assert.deepEqual(nodeRun.setSelected, [["n1"]], "pressing one node of a locked group selects that node");
  assert.deepEqual(nodeRun.notices, []);
  nodeRun.gestures.onPointerMove(nodeRun.eventOf(nodeRun.elementOf("n1"), { clientX: 20, clientY: 10 }));
  assert.deepEqual(nodeRun.notices, [ARTBOARD_LOCKED_REASON]);
  nodeRun.gestures.endDrag(nodeRun.eventOf(nodeRun.elementOf("n1")));
  assert.deepEqual(nodeRun.updates, []);
});

test("a native drag never blocks selecting an HTML element on the next frame press", () => {
  const scene = sceneOf();
  const requests: { readonly kind: string; readonly point: unknown }[] = [];
  const run = mountGestures({
    scene,
    selected: ["n1"],
    artboardSelected: "frame-1",
    interior: {
      interiorEditing: true,
      requestInteriorHit: (kind: string, point: unknown) => {
        requests.push({ kind, point });
        return `${kind}:1`;
      },
    },
  });
  const node = scene.frames[0]?.nodes[0] as SceneNode;
  run.gestures.startDrag(run.eventOf(run.elementOf("n1"), { clientX: 10, clientY: 10 }), node, "move");
  run.gestures.onPointerMove(run.eventOf(run.elementOf("n1"), { clientX: 20, clientY: 10 }));
  assert.equal(run.gestures.nodeDragged.current, true);
  run.gestures.endDrag(run.eventOf(run.elementOf("n1")));
  assert.equal(run.gestures.nodeDragged.current, true, "the flag stays set after release to guard the same drag");
  const frameEvent = run.eventOf(run.elementOf("frame-1"), { clientX: 30, clientY: 30 });
  run.gestures.startFrameDrag(frameEvent, run.frame);
  run.gestures.onFramePointerUp(frameEvent);
  assert.deepEqual(requests, [{ kind: "select", point: { x: 12, y: 12 } }]);
});

test("a new stage press clears the previous drag flags", () => {
  const scene = sceneOf();
  const run = mountGestures({ scene, selected: ["n1"], artboardSelected: "frame-1" });
  const node = scene.frames[0]?.nodes[0] as SceneNode;
  run.gestures.startDrag(run.eventOf(run.elementOf("n1"), { clientX: 10, clientY: 10 }), node, "move");
  run.gestures.onPointerMove(run.eventOf(run.elementOf("n1"), { clientX: 20, clientY: 10 }));
  assert.equal(run.gestures.nodeDragged.current, true);
  run.gestures.startStageGesture(run.eventOf(run.elementOf("frame-1"), { clientX: 10, clientY: 10 }));
  assert.equal(run.gestures.nodeDragged.current, false);
});

test("a frame drag never blocks selecting an HTML element on the next frame press", () => {
  const scene = sceneOf({ locked: false });
  const requests: { readonly kind: string; readonly point: unknown }[] = [];
  const run = mountGestures({
    scene,
    selected: [],
    artboardSelected: "frame-1",
    interior: {
      interiorEditing: true,
      requestInteriorHit: (kind: string, point: unknown) => {
        requests.push({ kind, point });
        return `${kind}:1`;
      },
    },
  });
  const frameEvent = (clientX: number) => run.eventOf(run.elementOf("frame-1"), { clientX, clientY: 30 });
  run.gestures.startFrameDrag(frameEvent(10), run.frame);
  run.gestures.onFramePointerMove(frameEvent(30));
  run.gestures.onFramePointerUp(frameEvent(30));
  assert.deepEqual(requests, [], "the same frame drag is not a click on an element");
  canvasHookRuntime.props = {
    ...(canvasHookRuntime.props as Record<string, unknown>),
    readOnly: true,
    allowEdits: false,
    sceneWrites: false,
  };
  canvasHookRuntime.render();
  const next = frameEvent(30);
  run.gestures.startFrameDrag(next, run.frame);
  run.gestures.onFramePointerUp(next);
  assert.deepEqual(requests, [{ kind: "select", point: { x: 12, y: 12 } }]);
});

test("a reader press on the selected artboard selects the HTML element under it without writing", () => {
  const scene = sceneOf({ locked: false });
  const requests: { readonly kind: string; readonly point: unknown }[] = [];
  const run = mountGestures({
    scene,
    readOnly: true,
    allowEdits: false,
    sceneWrites: false,
    artboardSelected: "frame-1",
    interior: {
      interiorEditing: true,
      requestInteriorHit: (kind: string, point: unknown) => {
        requests.push({ kind, point });
        return `${kind}:1`;
      },
    },
  });
  const event = run.eventOf(run.elementOf("frame-1"), { clientX: 30, clientY: 30 });
  run.gestures.startFrameDrag(event, run.frame);
  assert.equal(run.captures.includes(1), true, "the press captures the pointer so release still selects");
  run.gestures.onFramePointerUp(event);
  assert.deepEqual(requests, [{ kind: "select", point: { x: 12, y: 12 } }]);
  assert.deepEqual(run.setSelected, []);
  assert.deepEqual(run.updates, [], "a reader press never publishes a scene");
  assert.deepEqual(run.commits, [], "a reader press never records history");
});

test("interior pointer selects the pressed element and only announces element drag at the threshold", () => {
  const scene = sceneOf();
  const activeFrame = scene.frames[0] as SceneFrame;
  const notices: string[] = [];
  const hitTests: string[] = [];
  const requests: { readonly kind: string; readonly point: unknown }[] = [];
  const element = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  };
  const selection = {
    frameId: "frame-1",
    pageId: "page-1",
    hit: { id: "0/1", ancestors: ["0"], tag: "p", box: { x: 0, y: 0, width: 100, height: 100 } },
  };
  const moveDrag = { current: null as unknown };
  const pressPoint = { current: null as unknown };
  const pointer = useInteriorPointer({
    drag: { current: null },
    frameDrag: { current: null },
    panDrag: { current: null },
    spaceHeld: { current: false },
    frameDragged: { current: false },
    nodeDragged: { current: false },
    readOnly: false,
    sceneWrites: true,
    scale: 1,
    interior: {
      artboardFrame: activeFrame,
      interiorEditing: true,
      interiorHoverId: { current: null },
      interiorHoverAt: { current: null },
      setInteriorHover: () => {},
      interiorMoveDrag: moveDrag,
      requestInteriorHit: (kind: string, point: unknown) => {
        requests.push({ kind, point });
        return `${kind}:1`;
      },
      interiorPressPoint: pressPoint,
      interiorChannel: {
        current: {
          hitTest: (requestId: string) => hitTests.push(requestId),
        },
      },
      interiorSeq: { current: 0 },
      interiorEditHit: { current: null },
      interiorTextRef: { current: null },
      setInteriorText: () => {},
      stopInteriorText: () => {},
      interiorSelection: selection,
      interiorMoveDragged: { current: false },
      setInteriorMoveRefusal: () => {},
      setInteriorMoveOffset: () => {},
      interiorMoveHit: { current: null },
      interiorEditPoint: { current: null },
    },
    onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
  }) as Pointer;
  const event = { clientX: 10, clientY: 10, pointerId: 1, currentTarget: element };
  pointer.startInteriorPress(event, activeFrame);
  assert.deepEqual(notices, [], "pressing an element is silent");
  const elementDrag = pointer.startInteriorElementDrag(event, activeFrame);
  assert.equal(elementDrag, true, "the locked element drag is claimed rather than starting a frame drag");
  assert.deepEqual(notices, [], "pressing inside the selected element does not announce yet");
  assert.notEqual(pressPoint.current, null, "the press point is kept for selection");
  pointer.endInteriorElementDrag(event);
  pointer.selectInteriorAtPress();
  assert.deepEqual(requests, [{ kind: "select", point: { x: 40, y: 40 } }], "the press selects under the pointer");
  assert.deepEqual(notices, [], "selecting is silent");

  pointer.startInteriorPress(event, activeFrame);
  pointer.startInteriorElementDrag(event, activeFrame);
  pointer.moveInteriorElement({ ...event, clientX: 11 });
  assert.deepEqual(notices, [], "moving under the threshold is silent");
  pointer.moveInteriorElement({ ...event, clientX: 20 });
  assert.deepEqual(notices, [ARTBOARD_LOCKED_REASON], "moving past the threshold announces once");
  pointer.moveInteriorElement({ ...event, clientX: 30 });
  assert.equal(notices.length, 1);
  pointer.endInteriorElementDrag({ ...event, clientX: 30 });
  assert.deepEqual(notices, [ARTBOARD_LOCKED_REASON]);

  const before = hitTests.length;
  pointer.startTextEditAt(event, activeFrame);
  assert.equal(hitTests.length, before, "a double-click never asks for a text edit in a locked artboard");
  assert.equal(notices.length, 2);
});

test("a locked press inside a selected element or group still selects under the pointer", () => {
  const scene = sceneOf();
  const requests: { readonly kind: string; readonly point: unknown }[] = [];
  const frameRun = mountGestures({
    scene,
    selected: [],
    artboardSelected: "frame-1",
    interior: {
      interiorEditing: true,
      requestInteriorHit: (kind: string, point: unknown) => {
        requests.push({ kind, point });
        return `${kind}:1`;
      },
      interiorSelection: {
        frameId: "frame-1",
        pageId: "page-1",
        hit: { id: "0/1", ancestors: ["0"], tag: "p", box: { x: 0, y: 0, width: 100, height: 100 } },
      },
    },
  });
  const frameEvent = frameRun.eventOf(frameRun.elementOf("frame-1"), { clientX: 30, clientY: 30 });
  frameRun.gestures.startFrameDrag(frameEvent, frameRun.frame);
  assert.equal(
    frameRun.captures.includes(1),
    true,
    "a locked press captures the pointer so pointerup still selects on mouse and touch",
  );
  frameRun.gestures.onFramePointerUp(frameEvent);
  assert.deepEqual(requests, [{ kind: "select", point: { x: 12, y: 12 } }]);

  canvasHookRuntime.unmount();
  const groupRun = mountGestures({ scene, selected: ["n1", "n2"], artboardSelected: null });
  groupRun.gestures.startFrameDrag(
    groupRun.eventOf(groupRun.elementOf("frame-1"), { clientX: 70, clientY: 30 }),
    groupRun.frame,
  );
  assert.deepEqual(groupRun.setSelected, [["n1"]], "a press selects the node under the pointer inside the group");
  assert.deepEqual(groupRun.notices, []);
});

const openSession = (initialLocked: boolean) => {
  const sent: unknown[] = [];
  const notices: string[] = [];
  const target = { frameId: "board", nodeId: "0/1", name: "<p> in Board" };
  const frameOf = (locked: boolean) =>
    ({
      id: "board",
      name: "Board",
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      page: "page-1",
      html: "<p>x</p>",
      mode: "fixed",
      locked,
    }) as unknown as SceneFrame;
  const propsOf = (locked: boolean) => ({ locked });
  const Harness = (given: { locked: boolean }) =>
    useInteriorSession({
      interiorKey: "board-key",
      frame: frameOf(given.locked),
      artboardView: { frameId: "board", pageId: "page-1" },
      interaction: null,
      writesSettled: true,
      onInteriorOp: (ops: unknown) => sent.push(ops),
      onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
    });
  canvasHookRuntime.mount(Harness as never, propsOf(initialLocked));
  const session = () => canvasHookRuntime.value as Session;
  const patches: unknown[] = [];
  const appearances: unknown[] = [];
  const moves: unknown[] = [];
  const edits: unknown[] = [];
  let snapshotId = "";
  session().interiorChannel.current = {
    snapshot: (id: string) => {
      snapshotId = id;
    },
    patch: (id: string, request: unknown) => patches.push({ id, request }),
    patchAppearance: (id: string, nodeId: string, style: unknown) => appearances.push({ id, nodeId, style }),
    move: (id: string, request: unknown) => moves.push({ id, request }),
    editText: (id: string, command: unknown) => edits.push({ id, command }),
  };
  const read = (digest: string) => {
    session().requestInteriorSnapshot();
    session().onInteriorReply({
      kind: "snapshot",
      requestId: snapshotId,
      snapshot: { digest, root: { id: "0", tag: "body", styles: {}, children: [] } },
    });
  };
  read("d".repeat(16));
  return {
    session,
    target,
    sent,
    notices,
    patches,
    appearances,
    moves,
    edits,
    lock: () => {
      canvasHookRuntime.props = propsOf(true);
      canvasHookRuntime.render();
    },
  };
};

test("an interior session refuses every write to a locked artboard", () => {
  const opened = openSession(true);
  opened.session().requestInteriorPatch(opened.target, [{ kind: "inline-style", name: "width", value: "40px" }]);
  opened.session().requestInteriorStyle(opened.target, { color: "#000000" });
  opened.session().requestInteriorMove({ nodeId: "0/1", parentId: "0", index: 0 });
  opened.session().beginTextEdit({ id: "0/1", tag: "p", ancestors: ["0"], box: { x: 0, y: 0, width: 10, height: 10 } });
  assert.deepEqual(opened.patches, []);
  assert.deepEqual(opened.appearances, []);
  assert.deepEqual(opened.moves, []);
  assert.deepEqual(opened.edits, []);
  assert.deepEqual(opened.sent, []);
  assert.equal(opened.notices.length, 4);
});

test("a lock arriving discards held, pending and queued property edits", () => {
  const opened = openSession(false);
  const targetB = { frameId: "board", nodeId: "0/2", name: "<button> in Board" };
  opened
    .session()
    .propertyEdits.hold("interior", () =>
      opened.session().requestInteriorPatch(opened.target, [{ kind: "inline-style", name: "width", value: "999px" }]),
    );
  opened.session().requestInteriorPatch(opened.target, [{ kind: "inline-style", name: "width", value: "240px" }]);
  opened.session().requestInteriorPatch(targetB, [{ kind: "inline-style", name: "width", value: "80px" }]);
  assert.equal(opened.patches.length, 1, "one edit is in flight and the next is queued");
  opened.lock();
  opened.session().propertyEdits.flush();
  opened.session().onInteriorReply({
    kind: "patch",
    requestId: (opened.patches[0] as { id: string }).id,
    nodeId: "0/1",
    digest: "e".repeat(16),
    changed: true,
  });
  assert.equal(opened.patches.length, 1, "the held edit is not sent");
  assert.deepEqual(opened.sent, [], "the queued and pending edits never publish");
});

test("interior insert and structure refuse a locked artboard", () => {
  const scene = sceneOf();
  const activeFrame = scene.frames[0] as SceneFrame;
  const notices: string[] = [];
  const inserts: unknown[] = [];
  const structures: unknown[] = [];
  let flushed = 0;
  const editing = useInteriorEdits({
    placementOf: () => ({ x: 0, y: 0 }),
    scale: 1,
    sceneWrites: true,
    onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
    interior: {
      interiorHover: null,
      artboardFrame: activeFrame,
      interiorSelection: {
        frameId: "frame-1",
        pageId: "page-1",
        hit: { id: "0/1", ancestors: ["0"], tag: "p", box: { x: 0, y: 0, width: 50, height: 20 } },
      },
      interiorSnapshot: null,
      interiorChannel: {
        current: {
          insert: (requestId: string, request: unknown) => inserts.push({ requestId, request }),
          structure: (requestId: string, op: string, nodeId: string) => structures.push({ requestId, op, nodeId }),
        },
      },
      interiorSeq: { current: 0 },
      requestInteriorStyle: () => {},
      beforeInteriorStructure: () => {
        flushed += 1;
      },
      interiorEditing: true,
      interiorView: { current: { frameId: "frame-1", pageId: "page-1" } },
      interiorInsertIdRef: { current: null },
      setInteriorInsertPending: () => {},
      interiorStructureRef: { current: () => {} },
      setInteriorSelection: () => {},
      interiorText: null,
      track: () => {},
    },
  }) as InteriorEdits;
  editing.applyInteriorInsert("text");
  editing.applyInteriorStructure("duplicate");
  assert.deepEqual(inserts, []);
  assert.deepEqual(structures, []);
  assert.equal(flushed, 0, "held property edits are not flushed for a locked artboard");
  assert.equal(notices.length, 2);
});

test("a layer drag on a locked frame stays silent until the layer threshold and never sends a reorder", () => {
  const scene = sceneOf();
  const updates: Scene[] = [];
  const commits: Scene[] = [];
  const notices: string[] = [];
  const Harness = () =>
    useLayerDrag({
      readOnly: false,
      scene,
      visibleNotes: [],
      session: { current: { state: { scene } } },
      commitEdit: (before: Scene) => commits.push(before),
      update: (next: Scene) => updates.push(next),
      onLockedAttempt: () => notices.push(ARTBOARD_LOCKED_REASON),
    });
  canvasHookRuntime.mount(Harness as never, {});
  const drag = canvasHookRuntime.value as LayerDrag;
  const element = {
    getBoundingClientRect: () => ({ height: 24 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  };
  const event = (clientY: number) => ({
    button: 0,
    pointerId: 1,
    clientY,
    currentTarget: element,
    stopPropagation: () => {},
  });
  drag.startLayerDrag(event(10), "n1");
  assert.deepEqual(notices, [], "pressing a locked layer row is silent");
  drag.onLayerDragMove(event(12));
  assert.deepEqual(notices, [], "moving under the layer threshold is silent");
  drag.onLayerDragMove(event(20));
  assert.deepEqual(notices, [ARTBOARD_LOCKED_REASON]);
  drag.onLayerDragMove(event(30));
  assert.equal(notices.length, 1);
  drag.endLayerDrag(event(30));
  assert.deepEqual(updates, []);
  assert.deepEqual(commits, []);
  assert.equal(drag.layerDragged.current, true, "the drag flag stays set after the pointer is released");
  drag.startLayerDrag(event(10), "n1");
  assert.equal(drag.layerDragged.current, false, "the next pointer down resets the drag flag");
});

test("a layer press that cannot drag still clears the previous drag flag", () => {
  const scene = sceneOf();
  const Harness = (given: { readonly readOnly: boolean }) =>
    useLayerDrag({
      readOnly: given.readOnly,
      scene,
      visibleNotes: [],
      session: { current: { state: { scene } } },
      commitEdit: () => {},
      update: () => {},
    });
  canvasHookRuntime.mount(Harness as never, { readOnly: false });
  const element = {
    getBoundingClientRect: () => ({ height: 24 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  };
  const event = (clientY: number) => ({
    button: 0,
    pointerId: 1,
    clientY,
    currentTarget: element,
    stopPropagation: () => {},
  });
  const drag = canvasHookRuntime.value as LayerDrag;
  drag.startLayerDrag(event(10), "n1");
  drag.onLayerDragMove(event(20));
  drag.endLayerDrag(event(30));
  assert.equal(drag.layerDragged.current, true);
  canvasHookRuntime.props = { readOnly: true };
  canvasHookRuntime.render();
  const next = canvasHookRuntime.value as LayerDrag;
  next.startLayerDrag(event(10), "n1");
  assert.equal(next.layerDragged.current, false, "the next press clears the flag before any refusal");
});

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the stage, renderers, design system and notice wire the lock reason", () => {
  const stage = source("../apps/dashboard/src/canvas/stage/CanvasStage.tsx");
  assert.match(stage, /ARTBOARD_LOCKED_REASON/);
  const elementBar = source("../apps/dashboard/src/canvas/stage/ElementBar.tsx");
  assert.match(elementBar, /writeReason/);
  const renderers = source("../apps/dashboard/src/canvas/stage/useNodeRenderers.tsx");
  assert.match(renderers, /onLockedAttempt|ARTBOARD_LOCKED_REASON|lockedArtboardHolds/);
  const system = source("../apps/dashboard/src/canvas/design-system-panel.tsx");
  assert.match(system, /ARTBOARD_LOCKED_REASON/);
  const workspace = source("../apps/dashboard/src/canvas/canvas-workspace.tsx");
  assert.match(workspace, /StagePill/);
  const editing = source("../apps/dashboard/src/canvas/canvas-editing.tsx");
  assert.match(editing, /ARTBOARD_LOCKED_REASON/);
});
