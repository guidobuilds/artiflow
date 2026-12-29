import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly unmount: () => void;
  readonly render: () => void;
  props: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const SHORTCUTS = new URL("../apps/dashboard/src/canvas/hooks/useCanvasShortcuts.ts", import.meta.url).href;
const { useCanvasShortcuts } = (await import(SHORTCUTS)) as {
  useCanvasShortcuts: (props: unknown) => void;
};

type TargetSpec = {
  readonly tags?: readonly string[];
  readonly roles?: readonly string[];
  readonly classes?: readonly string[];
  readonly frame?: boolean;
  readonly editable?: boolean;
};

class FakeTarget {
  readonly tags: readonly string[];
  readonly roles: readonly string[];
  readonly classes: readonly string[];
  readonly frame: boolean;
  readonly editable: boolean;
  readonly isContentEditable: boolean;

  constructor(spec: TargetSpec = {}) {
    this.tags = spec.tags ?? [];
    this.roles = spec.roles ?? [];
    this.classes = spec.classes ?? [];
    this.frame = spec.frame ?? false;
    this.editable = spec.editable ?? false;
    this.isContentEditable = spec.editable ?? false;
  }

  closest(selector: string): FakeTarget | null {
    const parts = selector.split(",").map((part) => part.trim());
    const matches = parts.some((part) => {
      if (["button", "a", "input", "textarea", "select", "iframe", "aside"].includes(part))
        return this.tags.includes(part);
      if (part === "[contenteditable]") return this.editable;
      if (part === ".canvas-stage") return this.classes.includes("canvas-stage");
      if (part === "[data-artifact-frame]") return this.frame;
      if (part === "[data-artifact-bar]" || part === "[data-artifact-floating-panel]") return false;
      const role = /^\[role="([^"]+)"\]$/.exec(part);
      if (role !== null) return this.roles.includes(role[1] ?? "");
      return false;
    });
    return matches ? this : null;
  }
}

const node = { id: "0/1", tag: "p", text: "Hello", children: [] };
const emptyNode = { id: "0/2", tag: "div", text: "", children: [] };
const container = { id: "0/3", tag: "div", text: "Hello", children: [emptyNode] };
const snapshot = {
  digest: "d".repeat(16),
  root: {
    id: "0",
    tag: "body",
    text: "",
    children: [{ id: "0/0", tag: "div", text: "", children: [] }, node, emptyNode, container],
  },
};
const hit = {
  id: "0/1",
  ancestors: ["0"],
  tag: "p",
  box: { x: 0, y: 0, width: 10, height: 10 },
};
const scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [{ id: "frame-1", name: "Board", x: 0, y: 0, w: 200, h: 100, nodes: [] }],
  nodes: [],
} as unknown as Scene;

const listeners = new Map<string, Set<(event: unknown) => void>>();
const globals = globalThis as {
  HTMLElement?: unknown;
  document?: unknown;
  window?: unknown;
};
const original = {
  HTMLElement: globals.HTMLElement,
  document: globals.document,
  window: globals.window,
};

const installDom = () => {
  globals.HTMLElement = FakeTarget;
  globals.document = { body: new FakeTarget(), activeElement: null };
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
};

const uninstallDom = () => {
  globals.HTMLElement = original.HTMLElement;
  globals.document = original.document;
  globals.window = original.window;
  listeners.clear();
};

const calls = () => {
  const state = {
    structures: [] as string[],
    edits: [] as Scene[],
    selected: [] as string[][],
    begun: [] as unknown[],
    undone: 0,
    redone: 0,
  };
  return state;
};

const open = (patch: Record<string, unknown> = {}) => {
  const state = calls();
  const props = {
    enabled: true,
    selected: [],
    readOnly: false,
    sceneWrites: true,
    scene,
    session: { current: { state: { scene } } },
    interiorSelection: { frameId: "frame-1", pageId: "page-1", hit },
    interiorSnapshotRef: { current: snapshot },
    interiorStructureRef: { current: (op: string) => state.structures.push(op) },
    stepFrame: () => {},
    editScene: (next: Scene) => state.edits.push(next),
    endTextEdit: () => {},
    redo: () => {
      state.redone += 1;
    },
    undo: () => {
      state.undone += 1;
    },
    requestInteriorMove: () => {},
    requestInteriorSnapshot: () => {},
    setInteriorMoveRefusal: () => {},
    setSelected: (ids: string[]) => state.selected.push(ids),
    beginTextEdit: (value: unknown) => state.begun.push(value),
    ...patch,
  };
  const Harness = (given: unknown) => {
    useCanvasShortcuts(given);
    return null;
  };
  canvasHookRuntime.mount(Harness as never, props);
  const dispatch = (key: string, patch: Record<string, unknown> = {}) => {
    const event = {
      key,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: new FakeTarget({ classes: ["canvas-stage"] }),
      preventDefault: () => {
        event.defaultPrevented = true;
      },
      ...patch,
    };
    for (const listener of listeners.get("keydown") ?? []) listener(event);
    return event;
  };
  return { state, props, dispatch };
};

beforeEach(() => installDom());

afterEach(() => {
  canvasHookRuntime.unmount();
  uninstallDom();
});

test("Enter starts text editing for the selected element on the canvas", () => {
  const run = open();
  const event = run.dispatch("Enter");
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(run.state.begun, [hit]);

  const body = open({});
  const bodyEvent = body.dispatch("Enter", {
    target: globals.document && (globals.document as { body: unknown }).body,
  });
  assert.equal(bodyEvent.defaultPrevented, true);
  assert.equal(body.state.begun.length, 1);
});

test("Enter ignores buttons, links, toolbars, menus, dialogs, fields and iframes", () => {
  const targets = [
    new FakeTarget({ tags: ["button"] }),
    new FakeTarget({ tags: ["a"] }),
    new FakeTarget({ roles: ["button"] }),
    new FakeTarget({ roles: ["toolbar"] }),
    new FakeTarget({ roles: ["menu"] }),
    new FakeTarget({ roles: ["dialog"] }),
    new FakeTarget({ tags: ["input"] }),
    new FakeTarget({ editable: true }),
    new FakeTarget({ tags: ["iframe"] }),
  ];
  for (const target of targets) {
    const run = open();
    const event = run.dispatch("Enter", { target });
    assert.equal(event.defaultPrevented, false, `${target.tags.join(",")}${target.roles.join(",")}`);
    assert.equal(run.state.begun.length, 0);
  }
});

test("Enter needs editable text, writes, no modifiers, no repeat and no composition", () => {
  const noText = open({
    interiorSelection: { frameId: "frame-1", pageId: "page-1", hit: { ...hit, id: "0/2", tag: "div" } },
  });
  assert.equal(noText.dispatch("Enter").defaultPrevented, false);
  assert.equal(noText.state.begun.length, 0);
  const container = open({
    interiorSelection: { frameId: "frame-1", pageId: "page-1", hit: { ...hit, id: "0/3", tag: "div" } },
  });
  assert.equal(container.dispatch("Enter").defaultPrevented, false);
  assert.equal(container.state.begun.length, 0);
  for (const patch of [
    { readOnly: true },
    { sceneWrites: false },
    { interiorSelection: null },
    { interiorSnapshotRef: { current: null } },
  ]) {
    const run = open(patch);
    assert.equal(run.dispatch("Enter").defaultPrevented, false);
    assert.equal(run.state.begun.length, 0);
  }
  for (const eventPatch of [
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
    { repeat: true },
    { isComposing: true },
    { defaultPrevented: true },
  ]) {
    const run = open();
    const event = run.dispatch("Enter", eventPatch);
    if (eventPatch.defaultPrevented !== true) assert.equal(event.defaultPrevented, false, JSON.stringify(eventPatch));
    assert.equal(run.state.begun.length, 0);
  }
});

test("the editing shortcuts still duplicate, delete, undo and redo", () => {
  const duplicate = open();
  assert.equal(duplicate.dispatch("d", { metaKey: true }).defaultPrevented, true);
  assert.deepEqual(duplicate.state.structures, ["duplicate"]);

  const remove = open();
  assert.equal(remove.dispatch("Delete").defaultPrevented, true);
  assert.deepEqual(remove.state.structures, ["remove"]);

  const removeNodes = open({ selected: ["node-1"], interiorSelection: null });
  assert.equal(removeNodes.dispatch("Delete").defaultPrevented, true);
  assert.equal(removeNodes.state.edits.length, 1);
  assert.deepEqual(removeNodes.state.selected, [[]]);

  const history = open();
  assert.equal(history.dispatch("z", { metaKey: true }).defaultPrevented, true);
  assert.equal(history.dispatch("Z", { metaKey: true, shiftKey: true }).defaultPrevented, true);
  assert.equal(history.state.undone, 1);
  assert.equal(history.state.redone, 1);
});

test("the editing shortcuts do not act on a field, a menu or a dialog", () => {
  for (const target of [
    new FakeTarget({ tags: ["input"] }),
    new FakeTarget({ editable: true }),
    new FakeTarget({ roles: ["menu"] }),
    new FakeTarget({ roles: ["dialog"] }),
  ]) {
    const run = open({ selected: ["node-1"] });
    assert.equal(run.dispatch("Delete", { target }).defaultPrevented, false);
    assert.equal(run.dispatch("d", { metaKey: true, target }).defaultPrevented, false);
    assert.equal(run.dispatch("Enter", { target }).defaultPrevented, false);
    assert.equal(run.state.edits.length, 0);
    assert.equal(run.state.structures.length, 0);
    assert.equal(run.state.begun.length, 0);
  }
});
