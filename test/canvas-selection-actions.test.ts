import assert from "node:assert/strict";
import { test } from "node:test";

import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import { SCENE_FORMAT_VERSION, type Scene, type SceneCanvasNode } from "@artiflow/domain/scene";

import {
  canvasArrangeOf,
  canvasControlsOf,
  canvasLockedReason,
  canvasTopControlsOf,
  type CanvasAccess,
} from "../apps/dashboard/src/canvas/canvas-access.ts";
import type { ArtboardCommands } from "../apps/dashboard/src/canvas/hooks/useArtboardCommands.ts";
import {
  propertiesTargetOf,
  propertiesVisibilityOf,
  type PropertiesTarget,
  type PropertiesTargetInput,
} from "../apps/dashboard/src/canvas/properties-target.ts";
import {
  selectionBarOf,
  type SelectionAction,
  type SelectionBarInput,
  type SelectionBarModel,
} from "../apps/dashboard/src/canvas/selection-actions.ts";

const ENABLED: ControlState = { kind: "enabled" };
const ABSENT: ControlState = { kind: "absent" };
const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const note: SceneCanvasNode = {
  id: "note",
  type: "rect",
  x: 100,
  y: 0,
  w: 10,
  h: 10,
  fill: "#ffffff",
  page: "page-1",
};

const scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [
    { id: "page-1", name: "Page 1" },
    { id: "page-2", name: "Page 2" },
  ],
  frames: [
    {
      id: "frame-1",
      name: "Orders",
      page: "page-1",
      x: 0,
      y: 0,
      w: 640,
      h: 420,
      nodes: [
        { id: "shape", type: "rect", x: 0, y: 0, w: 10, h: 10, fill: "#000000" },
        { id: "label", type: "text", x: 0, y: 20, w: 10, h: 10, text: "Hi" },
        { id: "stroke", type: "path", x: 0, y: 40, w: 10, h: 10, d: "M0 0L10 10" },
        { id: "image", type: "image", x: 0, y: 60, w: 10, h: 10, assetId: "asset-1" },
      ],
    },
  ],
  nodes: [note],
} as unknown as Scene;

const targetOf = (patch: Partial<PropertiesTargetInput> = {}): PropertiesTarget =>
  propertiesTargetOf({
    scene,
    frames: scene.frames,
    notes: [note],
    selected: [],
    element: null,
    elementRead: "ready",
    artboardSelected: null,
    ...patch,
  });

const elementTarget = (): PropertiesTarget =>
  targetOf({
    element: {
      frameId: "frame-1",
      pageId: "page-1",
      hit: { id: "0/1", ancestors: [], tag: "button", box: { x: 0, y: 0, width: 10, height: 10 } },
    },
  });

const artboardTarget = (locked = false): PropertiesTarget =>
  targetOf({ frames: [{ ...scene.frames[0]!, locked }], artboardSelected: "frame-1" });

const shapeTarget = (): PropertiesTarget => targetOf({ selected: ["shape"] });
const textTarget = (): PropertiesTarget => targetOf({ selected: ["label"] });
const noteTarget = (): PropertiesTarget => targetOf({ selected: ["note"] });
const strokeTarget = (): PropertiesTarget => targetOf({ selected: ["stroke"] });
const imageTarget = (): PropertiesTarget => targetOf({ selected: ["image"] });
const severalTarget = (): PropertiesTarget => targetOf({ selected: ["shape", "label", "stroke"] });

const ROLES: readonly ArtifactAccess[] = ["owner", "editor", "commenter", "reader"];

const baseFacts = {
  comparing: false,
  oldVersion: false,
  frames: 1,
  looseNodes: 1,
  playable: true,
  anchorable: true,
};

const accessOf = (role: ArtifactAccess): CanvasAccess =>
  role === "owner" || role === "editor" ? "edit" : role === "commenter" ? "comment" : "view";

const screenFor = (role: ArtifactAccess, oldVersion = false) => {
  const readOnly = oldVersion || role === "commenter" || role === "reader";
  const access: CanvasAccess = oldVersion ? "view" : accessOf(role);
  const controls = canvasControlsOf({ access, readOnly });
  const top = canvasTopControlsOf({ ...baseFacts, oldVersion, role, agentWorking: false });
  const arrange = canvasArrangeOf(top.arrange, controls.editLocked);
  const writeReason = canvasLockedReason(top.edit, controls.editLocked);
  return { controls, top, arrange, download: top.download, writeReason };
};

const commandsOf = (
  patch: {
    readonly frameId?: string;
    readonly lock?: ControlState;
    readonly pressed?: boolean;
    readonly move?: ControlState;
    readonly copyLink?: ControlState;
    readonly download?: ControlState;
    readonly pages?: readonly { readonly id: string; readonly name: string }[];
  } = {},
): ArtboardCommands => {
  const pages = patch.pages ?? [
    { id: "page-1", name: "Page 1" },
    { id: "page-2", name: "Page 2" },
  ];
  return {
    frameId: patch.frameId ?? "frame-1",
    lock: { control: patch.lock ?? ENABLED, pressed: patch.pressed ?? false, run: () => {} },
    move: {
      control: patch.move ?? ENABLED,
      pageId: "page-1",
      pages,
      run: () => {},
    },
    copyLink: { control: patch.copyLink ?? ENABLED, notice: null, run: async () => {} },
    download: {
      control: patch.download ?? ENABLED,
      pending: false,
      notice: null,
      error: null,
      run: () => {},
    },
  };
};

const commandsForScreen = (role: ArtifactAccess, oldVersion = false): ArtboardCommands => {
  const screen = screenFor(role, oldVersion);
  return commandsOf({
    lock: screen.arrange,
    move: screen.arrange,
    copyLink: screen.top.copyLink,
    download: screen.top.download,
  });
};

const baseInput = (): SelectionBarInput => ({
  target: elementTarget(),
  propertiesControl: ENABLED,
  propertiesVisible: false,
  tool: "select",
  canEdit: true,
  arrange: ENABLED,
  writeReason: null,
  busy: false,
  canInsert: true,
  hasText: true,
  hasParent: true,
  textEditing: false,
  artboard: commandsOf(),
});

const barOf = (patch: Partial<SelectionBarInput> = {}): SelectionBarModel | null =>
  selectionBarOf({ ...baseInput(), ...patch });

const idsOf = (bar: SelectionBarModel | null): readonly string[] =>
  bar === null ? [] : bar.actions.map((action) => action.id);

const actionOf = (bar: SelectionBarModel | null, id: string): SelectionAction | undefined =>
  bar?.actions.find((action) => action.id === id);

const groupsOf = (bar: SelectionBarModel | null): readonly number[] =>
  bar === null ? [] : bar.actions.map((action) => action.group);

test("a part of a vector graphic keeps every action except Insert", () => {
  assert.deepEqual(idsOf(barOf({ canInsert: false, hasText: false })), [
    "duplicate",
    "select-parent",
    "delete",
    "properties",
  ]);
});

test("an element lists edit text, insert, duplicate, select parent, delete and properties in grouped order", () => {
  const bar = barOf();
  assert.deepEqual(bar, {
    kind: "element",
    key: elementTarget().key,
    name: "Element",
    count: null,
    actions: [
      { id: "edit-text", control: ENABLED, group: 0 },
      { id: "insert", control: ENABLED, group: 0 },
      { id: "duplicate", control: ENABLED, group: 0 },
      { id: "select-parent", control: ENABLED, group: 0 },
      { id: "delete", control: ENABLED, group: 1 },
      { id: "properties", control: ENABLED, pressed: false, group: 2 },
    ],
  });
  const withoutTextOrParent = barOf({ hasText: false, hasParent: false, propertiesVisible: true });
  assert.deepEqual(idsOf(withoutTextOrParent), ["insert", "duplicate", "delete", "properties"]);
  assert.deepEqual(groupsOf(withoutTextOrParent), [0, 0, 1, 2]);
  assert.equal(actionOf(withoutTextOrParent, "properties")?.pressed, true);
});

test("element edits block on writeReason before busy while select parent and properties stay enabled", () => {
  const busy = barOf({ busy: true });
  for (const id of ["edit-text", "insert", "duplicate", "delete"]) {
    assert.deepEqual(actionOf(busy, id)?.control, blocked("Working…"), id);
  }
  assert.deepEqual(actionOf(busy, "select-parent")?.control, ENABLED);
  assert.deepEqual(actionOf(busy, "properties")?.control, ENABLED);

  const written = barOf({ busy: true, writeReason: "This design is read only" });
  for (const id of ["edit-text", "insert", "duplicate", "delete"]) {
    assert.deepEqual(actionOf(written, id)?.control, blocked("This design is read only"), id);
  }
  assert.deepEqual(actionOf(written, "select-parent")?.control, ENABLED);
  assert.deepEqual(actionOf(written, "properties")?.control, ENABLED);
});

test("an element bar needs edit access and the select tool", () => {
  assert.equal(barOf({ canEdit: false }), null);
  for (const tool of ["hand", "artboard", "note", "pencil"] as const) {
    assert.equal(barOf({ tool }), null, tool);
  }
  assert.equal(barOf({ tool: "select" })?.kind, "element");
});

test("an artboard lists lock, move to page, copy link, download and properties with its command controls", () => {
  const bar = barOf({
    target: artboardTarget(),
    hasText: false,
    hasParent: false,
    artboard: commandsOf(),
  });
  assert.deepEqual(bar, {
    kind: "artboard",
    key: artboardTarget().key,
    name: "Orders",
    count: null,
    actions: [
      { id: "lock", control: ENABLED, pressed: false, group: 0 },
      { id: "move-page", control: ENABLED, group: 0 },
      { id: "copy-link", control: ENABLED, group: 0 },
      { id: "download", control: ENABLED, group: 0 },
      { id: "properties", control: ENABLED, pressed: false, group: 1 },
    ],
  });
  const onePage = barOf({
    target: artboardTarget(),
    artboard: commandsOf({ pages: [{ id: "page-1", name: "Page 1" }] }),
  });
  assert.deepEqual(idsOf(onePage), ["lock", "copy-link", "download", "properties"]);
  const noPages = barOf({ target: artboardTarget(), artboard: commandsOf({ pages: [] }) });
  assert.deepEqual(idsOf(noPages), ["lock", "copy-link", "download", "properties"]);
  const pressed = barOf({
    target: artboardTarget(true),
    artboard: commandsOf({ pressed: true }),
    propertiesVisible: true,
  });
  assert.equal(actionOf(pressed, "lock")?.pressed, true);
  assert.equal(actionOf(pressed, "properties")?.pressed, true);
  assert.deepEqual(actionOf(pressed, "properties")?.control, ENABLED);
});

test("artboard actions with absent controls leave the list", () => {
  const bar = barOf({
    target: artboardTarget(),
    artboard: commandsOf({ lock: ABSENT, move: ABSENT, copyLink: ABSENT, download: ABSENT }),
  });
  assert.deepEqual(idsOf(bar), ["properties"]);
  assert.deepEqual(groupsOf(bar), [1]);
});

test("items cover shapes, text, notes, strokes, images and several items with count only when two or more", () => {
  const cases: readonly { readonly target: PropertiesTarget; readonly count: number | null }[] = [
    { target: shapeTarget(), count: null },
    { target: textTarget(), count: null },
    { target: noteTarget(), count: null },
    { target: strokeTarget(), count: null },
    { target: imageTarget(), count: null },
    { target: severalTarget(), count: 3 },
  ];
  for (const entry of cases) {
    const bar = barOf({ target: entry.target });
    assert.equal(bar?.kind, "items", entry.target.name);
    assert.equal(bar?.key, entry.target.key);
    assert.equal(bar?.name, entry.target.name);
    assert.equal(bar?.count, entry.count, entry.target.name);
    assert.deepEqual(idsOf(bar), ["front", "back", "delete", "properties"]);
    assert.deepEqual(groupsOf(bar), [0, 0, 1, 2]);
    for (const id of ["front", "back", "delete", "properties"]) {
      assert.deepEqual(actionOf(bar, id)?.control, ENABLED, `${entry.target.name}/${id}`);
    }
    assert.equal(actionOf(bar, "properties")?.pressed, false);
  }
});

test("roles and version states follow the real top and arrange controls for every kind", () => {
  for (const role of ROLES) {
    for (const oldVersion of [false, true]) {
      const screen = screenFor(role, oldVersion);
      const label = `${role}/${oldVersion ? "old" : "current"}`;
      const common: Partial<SelectionBarInput> = {
        canEdit: screen.controls.elementBar,
        arrange: screen.arrange,
        writeReason: screen.writeReason,
        artboard: commandsForScreen(role, oldVersion),
      };

      const element = selectionBarOf({ ...baseInput(), ...common, target: elementTarget() });
      if (screen.controls.elementBar) {
        assert.notEqual(element, null, label);
        assert.deepEqual(actionOf(element, "insert")?.control, ENABLED, label);
        assert.deepEqual(actionOf(element, "delete")?.control, ENABLED, label);
      } else {
        assert.equal(element, null, label);
      }

      const items = selectionBarOf({ ...baseInput(), ...common, target: shapeTarget() });
      if (screen.arrange.kind === "absent") {
        assert.equal(items, null, label);
      } else {
        assert.notEqual(items, null, label);
        for (const id of ["front", "back", "delete"]) {
          assert.deepEqual(actionOf(items, id)?.control, screen.arrange, `${label}/${id}`);
        }
        assert.deepEqual(actionOf(items, "properties")?.control, ENABLED, label);
      }

      const artboard = selectionBarOf({ ...baseInput(), ...common, target: artboardTarget() });
      assert.notEqual(artboard, null, label);
      if (screen.arrange.kind === "absent") {
        assert.deepEqual(idsOf(artboard), ["copy-link", "download", "properties"], label);
      } else {
        assert.deepEqual(idsOf(artboard), ["lock", "move-page", "copy-link", "download", "properties"], label);
        assert.deepEqual(actionOf(artboard, "lock")?.control, screen.arrange, label);
        assert.deepEqual(actionOf(artboard, "move-page")?.control, screen.arrange, label);
      }
      assert.deepEqual(actionOf(artboard, "copy-link")?.control, screen.top.copyLink, label);
      assert.deepEqual(actionOf(artboard, "download")?.control, screen.top.download, label);
      assert.deepEqual(actionOf(artboard, "properties")?.control, ENABLED, label);
    }
  }
});

test("a plain artboard reader and commenter see copy link, download and properties", () => {
  for (const role of ["commenter", "reader"] as const) {
    for (const oldVersion of [false, true]) {
      const screen = screenFor(role, oldVersion);
      const bar = selectionBarOf({
        ...baseInput(),
        target: artboardTarget(),
        canEdit: screen.controls.elementBar,
        arrange: screen.arrange,
        writeReason: screen.writeReason,
        artboard: commandsForScreen(role, oldVersion),
      });
      assert.deepEqual(idsOf(bar), ["copy-link", "download", "properties"], `${role}/${oldVersion}`);
      assert.equal(actionOf(bar, "copy-link")?.control.kind, "enabled");
      assert.equal(actionOf(bar, "download")?.control.kind, "enabled");
      assert.equal(actionOf(bar, "properties")?.control.kind, "enabled");
    }
  }
});

test("an old version blocks editor artboard commands with the domain reason but keeps copy link and download", () => {
  const screen = screenFor("owner", true);
  const bar = selectionBarOf({
    ...baseInput(),
    target: artboardTarget(),
    canEdit: screen.controls.elementBar,
    arrange: screen.arrange,
    writeReason: screen.writeReason,
    artboard: commandsForScreen("owner", true),
  });
  assert.deepEqual(idsOf(bar), ["lock", "move-page", "copy-link", "download", "properties"]);
  assert.deepEqual(actionOf(bar, "lock")?.control, blocked("You’re viewing an old version"));
  assert.deepEqual(actionOf(bar, "move-page")?.control, blocked("You’re viewing an old version"));
  assert.deepEqual(actionOf(bar, "copy-link")?.control, ENABLED);
  assert.deepEqual(actionOf(bar, "download")?.control, ENABLED);
  assert.deepEqual(actionOf(bar, "properties")?.control, ENABLED);
});

test("a read-only editor gets blocked items and edits while properties stays enabled", () => {
  const top = canvasTopControlsOf({ ...baseFacts, role: "owner", agentWorking: false });
  const controls = canvasControlsOf({ access: "edit", readOnly: true });
  const arrange = canvasArrangeOf(top.arrange, controls.editLocked);
  const writeReason = canvasLockedReason(top.edit, controls.editLocked);
  assert.deepEqual(arrange, blocked("This design is read only"));
  const items = barOf({ target: shapeTarget(), arrange });
  for (const id of ["front", "back", "delete"]) {
    assert.deepEqual(actionOf(items, id)?.control, blocked("This design is read only"));
  }
  assert.deepEqual(actionOf(items, "properties")?.control, ENABLED);
  const element = barOf({
    target: elementTarget(),
    canEdit: controls.elementBar,
    writeReason,
  });
  assert.deepEqual(actionOf(element, "delete")?.control, blocked("This design is read only"));
  assert.deepEqual(actionOf(element, "select-parent")?.control, ENABLED);
  assert.deepEqual(actionOf(element, "properties")?.control, ENABLED);
});

test("busy affects element edits only, not artboard or native items", () => {
  const element = barOf({ busy: true });
  assert.deepEqual(actionOf(element, "insert")?.control, blocked("Working…"));
  const artboard = barOf({ target: artboardTarget(), busy: true });
  assert.deepEqual(actionOf(artboard, "lock")?.control, ENABLED);
  assert.deepEqual(actionOf(artboard, "download")?.control, ENABLED);
  const items = barOf({ target: shapeTarget(), busy: true });
  assert.deepEqual(actionOf(items, "front")?.control, ENABLED);
  assert.deepEqual(actionOf(items, "delete")?.control, ENABLED);
});

test("blocked states come in as input and stay visible with their reason", () => {
  const reason = "This artboard is locked";
  const artboard = barOf({
    target: artboardTarget(true),
    artboard: commandsOf({ pressed: true, move: blocked(reason), download: blocked("Exporting…") }),
  });
  assert.deepEqual(idsOf(artboard), ["lock", "move-page", "copy-link", "download", "properties"]);
  assert.equal(actionOf(artboard, "lock")?.pressed, true);
  assert.deepEqual(actionOf(artboard, "lock")?.control, ENABLED);
  assert.deepEqual(actionOf(artboard, "move-page")?.control, blocked(reason));
  assert.deepEqual(actionOf(artboard, "copy-link")?.control, ENABLED);
  assert.deepEqual(actionOf(artboard, "download")?.control, blocked("Exporting…"));
  const items = barOf({ target: shapeTarget(), arrange: blocked(reason) });
  assert.deepEqual(idsOf(items), ["front", "back", "delete", "properties"]);
  assert.deepEqual(actionOf(items, "front")?.control, blocked(reason));
  assert.deepEqual(actionOf(items, "back")?.control, blocked(reason));
  assert.deepEqual(actionOf(items, "delete")?.control, blocked(reason));
  assert.deepEqual(actionOf(items, "properties")?.control, ENABLED);
  const element = barOf({ writeReason: reason });
  assert.deepEqual(actionOf(element, "edit-text")?.control, blocked(reason));
  assert.deepEqual(actionOf(element, "delete")?.control, blocked(reason));
  assert.deepEqual(actionOf(element, "select-parent")?.control, ENABLED);
  assert.deepEqual(actionOf(element, "properties")?.control, ENABLED);
});

test("the bar returns null for none, non-select tools, disabled properties, text editing and absent arrange", () => {
  const none = targetOf();
  assert.equal(none.kind, "none");
  assert.equal(barOf({ target: none }), null);
  for (const tool of ["hand", "artboard", "note", "pencil"] as const) {
    assert.equal(barOf({ tool }), null, tool);
    assert.equal(barOf({ target: artboardTarget(), tool }), null, tool);
    assert.equal(barOf({ target: shapeTarget(), tool }), null, tool);
  }
  const noneModes = { playing: false, comparing: false, interacting: false, commenting: false };
  assert.equal(
    barOf({
      propertiesControl: propertiesVisibilityOf("inspector", { ...noneModes, playing: true }).control,
    }),
    null,
  );
  assert.equal(
    barOf({
      propertiesControl: propertiesVisibilityOf("inspector", { ...noneModes, comparing: true }).control,
    }),
    null,
  );
  assert.equal(
    barOf({
      propertiesControl: propertiesVisibilityOf("inspector", { ...noneModes, interacting: true }).control,
    }),
    null,
  );
  assert.equal(
    barOf({
      propertiesControl: propertiesVisibilityOf("inspector", { ...noneModes, commenting: true }).control,
    }),
    null,
  );
  assert.equal(barOf({ textEditing: true }), null);
  assert.equal(barOf({ target: elementTarget(), canEdit: false }), null);
  assert.equal(barOf({ target: shapeTarget(), arrange: ABSENT }), null);
  assert.equal(barOf({ target: artboardTarget(), artboard: null }), null);
  assert.equal(barOf({ target: artboardTarget(), artboard: commandsOf({ frameId: "other-frame" }) }), null);
});
