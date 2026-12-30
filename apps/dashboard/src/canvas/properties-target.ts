import type { ControlState } from "@artiflow/domain/artifact-controls";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import type { Scene, SceneCanvasNode, SceneFrame, SceneNode } from "@artiflow/domain/scene";

import type { ArtifactPanelState } from "../components/chrome/use-artifact-panel.ts";

import { CANVAS_COMMENT_DRAFT_REASON, CANVAS_INTERACTING_REASON } from "./canvas-access.ts";
import type { InteriorSelection } from "./interior-selection.ts";
import { selectionNameOf, type SelectionNameInput } from "./inspector/selection-name.ts";
import { locateNode } from "./scene-api.ts";

export const PROPERTIES_LABEL = "Properties";
export const PROPERTIES_PANEL_ID = "canvas-properties";
export const PROPERTIES_EMPTY_TITLE = "Nothing selected";
export const PROPERTIES_EMPTY_HINT = "Select an artboard or an element to see its properties.";
export const PROPERTIES_READING = "Reading this element…";

export type PropertiesModes = {
  readonly playing: boolean;
  readonly comparing: boolean;
  readonly interacting: boolean;
  readonly commenting: boolean;
};

export type PropertiesVisibility = {
  readonly open: boolean;
  readonly visible: boolean;
  readonly control: ControlState;
};

export const propertiesVisibilityOf = (panel: ArtifactPanelState, modes: PropertiesModes): PropertiesVisibility => {
  const open = panel === "inspector";
  const hidden = modes.playing || modes.comparing || modes.interacting || modes.commenting;
  const control: ControlState =
    modes.playing || modes.comparing
      ? { kind: "absent" }
      : modes.interacting
        ? { kind: "blocked", reason: CANVAS_INTERACTING_REASON }
        : modes.commenting
          ? { kind: "blocked", reason: CANVAS_COMMENT_DRAFT_REASON }
          : { kind: "enabled" };
  return { open, visible: open && !hidden, control };
};

export type PropertiesTarget =
  | {
      readonly kind: "none";
      readonly key: "none";
      readonly name: string;
      readonly title: string;
      readonly detail: string;
    }
  | {
      readonly kind: "selection";
      readonly key: string;
      readonly name: string;
      readonly title: string;
      readonly detail: string;
      readonly count: number;
    }
  | {
      readonly kind: "text" | "path";
      readonly key: string;
      readonly name: string;
      readonly title: string;
      readonly detail: string;
      readonly node: SceneNode;
    }
  | {
      readonly kind: "element";
      readonly key: string;
      readonly name: string;
      readonly title: string;
      readonly detail: string;
      readonly frameId: string;
      readonly nodeId: string;
      readonly state: "ready" | "reading" | "missing";
    }
  | {
      readonly kind: "artboard";
      readonly key: string;
      readonly name: string;
      readonly title: string;
      readonly detail: string;
      readonly frame: SceneFrame;
    };

export type PropertiesTargetInput = {
  readonly scene: Scene;
  readonly frames: readonly SceneFrame[];
  readonly notes: readonly SceneCanvasNode[];
  readonly selected: readonly string[];
  readonly element: InteriorSelection | null;
  readonly elementRead: "ready" | "reading" | "missing";
  readonly artboardSelected: string | null;
  readonly snapshot?: InteriorSnapshot | null;
  readonly artboardName?: string | null;
};

export const elementKeyOf = (frameId: string, nodeId: string): string => `element:${frameId}:${nodeId}`;

const copyOf = (
  input: SelectionNameInput,
): { readonly name: string; readonly title: string; readonly detail: string } => {
  const selection = selectionNameOf(input);
  return {
    name: selection.label,
    title: selection.title,
    detail: `${selection.type} · ${selection.container}`,
  };
};

export const propertiesTargetOf = (input: PropertiesTargetInput): PropertiesTarget => {
  const scene = input.scene;
  const frames = input.frames;
  const notes = input.notes;
  const pages = scene.pages ?? [];
  const pageNameOf = (frame: SceneFrame | null): string => {
    const pageId = frame?.page ?? pages[0]?.id ?? null;
    const found = pages.find((entry) => entry.id === pageId);
    return found?.name ?? pages[0]?.name ?? "Canvas";
  };
  const shown = input.selected.flatMap((id) => {
    const located = locateNode(scene, id);
    if (located === null) return [];
    const owner = located.frame;
    const here =
      owner === null ? notes.some((entry) => entry.id === id) : frames.some((entry) => entry.id === owner.id);
    return here ? [{ node: located.node, frame: owner }] : [];
  });
  const first = shown[0];
  if (first !== undefined) {
    const selected = shown.map((entry) => entry.node.id);
    const copy = copyOf({
      scene,
      frames,
      notes,
      selected,
      element: null,
      artboardSelected: null,
      snapshot: null,
      artboardName: null,
      pageName: pageNameOf(first.frame),
    });
    if (shown.length === 1 && first.node.type === "text")
      return { kind: "text", key: `text:${first.node.id}`, ...copy, node: first.node };
    if (shown.length === 1 && first.node.type === "path")
      return { kind: "path", key: `path:${first.node.id}`, ...copy, node: first.node };
    return {
      kind: "selection",
      key: `selection:${selected.join(",")}`,
      ...copy,
      count: shown.length,
    };
  }
  const element = input.element;
  if (element !== null && frames.some((entry) => entry.id === element.frameId)) {
    const frame = frames.find((entry) => entry.id === element.frameId) ?? null;
    return {
      kind: "element",
      key: elementKeyOf(element.frameId, element.hit.id),
      ...copyOf({
        scene,
        frames,
        notes,
        selected: [],
        element,
        artboardSelected: null,
        snapshot: input.snapshot ?? null,
        artboardName: input.artboardName ?? frame?.name ?? null,
        pageName: pageNameOf(frame),
      }),
      frameId: element.frameId,
      nodeId: element.hit.id,
      state: input.elementRead,
    };
  }
  const artboard = frames.find((entry) => entry.id === input.artboardSelected);
  if (artboard !== undefined)
    return {
      kind: "artboard",
      key: `artboard:${artboard.id}`,
      ...copyOf({
        scene,
        frames,
        notes,
        selected: [],
        element: null,
        artboardSelected: artboard.id,
        snapshot: null,
        artboardName: null,
        pageName: pageNameOf(artboard),
      }),
      frame: artboard,
    };
  return {
    kind: "none",
    key: "none",
    ...copyOf({
      scene,
      frames,
      notes,
      selected: [],
      element: null,
      artboardSelected: null,
      snapshot: null,
      artboardName: null,
      pageName: pages[0]?.name ?? "Canvas",
    }),
  };
};

export const propertiesTargetExists = (scene: Scene, target: PropertiesTarget): boolean => {
  if (target.kind === "none") return true;
  if (target.kind === "artboard") return scene.frames.some((entry) => entry.id === target.frame.id);
  if (target.kind === "element") return scene.frames.some((entry) => entry.id === target.frameId);
  if (target.kind === "selection") {
    const ids = target.key.slice("selection:".length).split(",");
    return ids.some((id) => locateNode(scene, id) !== null);
  }
  return locateNode(scene, target.node.id) !== null;
};

export const propertiesAnnouncementOf = (target: PropertiesTarget): string =>
  target.kind === "none"
    ? PROPERTIES_EMPTY_TITLE
    : target.kind === "selection" && target.count > 1
      ? `${target.count} selected`
      : target.name;
