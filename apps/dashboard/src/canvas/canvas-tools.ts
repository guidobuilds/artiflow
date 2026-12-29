import type { ArtifactControls, ControlState } from "@artiflow/domain/artifact-controls";
import { frameHtmlOf, type SceneFrame } from "@artiflow/domain/scene";

import {
  CANVAS_ADD_FRAME_REASON,
  CANVAS_INLINE_FRAME_REASON,
  CANVAS_NOTHING_TO_REDO_REASON,
  CANVAS_NOTHING_TO_UNDO_REASON,
  CANVAS_STILL_LOADING_REASON,
} from "./canvas-access.ts";

export type CanvasTool = "select" | "hand" | "artboard" | "note" | "pencil";

export const VISIBLE_TOOLS: readonly CanvasTool[] = ["select", "hand", "artboard", "note", "pencil"];

export const ARTBOARD_CLICK_SLOP = 4;

export const ARTBOARD_DEFAULT_SIZE = { w: 1280, h: 800 } as const;

export const CREATE_TOOLS: readonly CanvasTool[] = ["artboard", "note", "pencil"];

export type CanvasToolHandlers = {
  readonly onPointerDown: () => void;
  readonly onPointerMove: () => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
};

const noop = (): void => {};

export const IDLE_TOOL_HANDLERS: CanvasToolHandlers = {
  onPointerDown: noop,
  onPointerMove: noop,
  onPointerUp: noop,
  onPointerCancel: noop,
};

export const toolHandlersOf = <Handlers extends CanvasToolHandlers>(
  map: Readonly<Record<CanvasTool, Handlers>>,
  tool: CanvasTool,
): Handlers => map[tool] ?? (IDLE_TOOL_HANDLERS as Handlers);

export type ScenePoint = { readonly x: number; readonly y: number };

export type SurfaceFrame = {
  readonly view: ScenePoint;
  readonly scale: number;
  readonly origin: ScenePoint;
};

const unitOf = (scale: number): number => (scale === 0 ? 1 : scale);

export const screenToScene = (point: ScenePoint, { view, scale, origin }: SurfaceFrame): ScenePoint => {
  const unit = unitOf(scale);
  return { x: (point.x - view.x) / unit + origin.x, y: (point.y - view.y) / unit + origin.y };
};

export const sceneToScreen = (point: ScenePoint, { view, scale, origin }: SurfaceFrame): ScenePoint => {
  const unit = unitOf(scale);
  return { x: (point.x - origin.x) * unit + view.x, y: (point.y - origin.y) * unit + view.y };
};

const TOOL_BY_KEY: Readonly<Record<string, CanvasTool>> = {
  v: "select",
  h: "hand",
  a: "artboard",
  n: "note",
  p: "pencil",
};

export type ToolShortcutEvent = {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
};

const typingSurface = (target: unknown): boolean => {
  if (typeof target !== "object" || target === null) return false;
  const closest = (target as { closest?: unknown }).closest;
  if (typeof closest !== "function") return false;
  return closest.call(target, 'input, textarea, select, [role="combobox"], [contenteditable]') !== null;
};

export const toolShortcut = (event: ToolShortcutEvent): CanvasTool | null => {
  if (event.defaultPrevented === true || event.isComposing === true) return null;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return null;
  if (typingSurface(event.target)) return null;
  const tool = TOOL_BY_KEY[event.key.toLowerCase()];
  return tool !== undefined && VISIBLE_TOOLS.includes(tool) ? tool : null;
};

export type CanvasBarIcon =
  "undo" | "redo" | "pointer" | "hand" | "artboard" | "note" | "pencil" | "text" | "rect" | "chat";

export type CanvasBarAction = {
  readonly label: string;
  readonly icon: CanvasBarIcon;
  readonly shortcut?: string;
  readonly pressed?: boolean;
};

export type CanvasBarItem =
  | { readonly type: "action"; readonly id: string; readonly control: ControlState; readonly value: CanvasBarAction }
  | { readonly type: "separator"; readonly id: string };

export type CanvasBarInput = {
  readonly controls: ArtifactControls;
  readonly tool: CanvasTool;
  readonly frame: SceneFrame | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly picking: boolean;
  readonly composing: boolean;
  readonly lock: string | null;
  readonly stageReady: boolean;
};

export const CANVAS_BAR_TOOL_IDS = ["select", "pan", "artboard", "note", "pencil", "text", "rect", "comment"] as const;

const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const visibleCanvasItems = (items: readonly CanvasBarItem[]): readonly CanvasBarItem[] => {
  const present = items.filter((item) => item.type !== "action" || item.control.kind !== "absent");
  if (!present.some((item) => item.type === "action")) return [];
  const kept = present.filter((item, index) => {
    if (item.type !== "separator") return true;
    if (index === 0 || index === present.length - 1) return false;
    return present[index + 1]?.type !== "separator";
  });
  return kept.length === present.length ? kept : visibleCanvasItems(kept);
};

export function canvasBarItems(input: CanvasBarInput): readonly CanvasBarItem[] {
  const { controls, tool, frame, picking, composing } = input;
  const locked = (control: ControlState): ControlState =>
    control.kind === "enabled" && input.lock !== null ? blocked(input.lock) : control;
  const staged = (control: ControlState): ControlState =>
    control.kind === "enabled" && !input.stageReady ? blocked(CANVAS_STILL_LOADING_REASON) : control;
  const framed = (control: ControlState): ControlState => {
    if (control.kind !== "enabled") return control;
    if (frame === null) return blocked(CANVAS_ADD_FRAME_REASON);
    if (frameHtmlOf(frame) !== null) return blocked(CANVAS_INLINE_FRAME_REASON);
    return control;
  };
  const undo = locked(controls.undo);
  const redo = locked(controls.redo);
  const edit = locked(controls.edit);
  const pressedTool = (id: CanvasTool): boolean => tool === id && !picking;
  const action = (id: string, control: ControlState, value: CanvasBarAction): CanvasBarItem => ({
    type: "action",
    id,
    control,
    value,
  });
  const separator = (id: string): CanvasBarItem => ({ type: "separator", id });
  return visibleCanvasItems([
    action("undo", undo.kind === "enabled" && !input.canUndo ? blocked(CANVAS_NOTHING_TO_UNDO_REASON) : undo, {
      label: "Undo",
      icon: "undo",
      shortcut: "⌘Z",
    }),
    action("redo", redo.kind === "enabled" && !input.canRedo ? blocked(CANVAS_NOTHING_TO_REDO_REASON) : redo, {
      label: "Redo",
      icon: "redo",
      shortcut: "⇧⌘Z",
    }),
    separator("separator-history"),
    action("select", staged(controls.select), {
      label: "Select",
      icon: "pointer",
      shortcut: "V",
      pressed: pressedTool("select"),
    }),
    action("pan", staged(controls.pan), {
      label: "Move around",
      icon: "hand",
      shortcut: "H",
      pressed: pressedTool("hand"),
    }),
    separator("separator-tools"),
    action("artboard", edit, { label: "Artboard", icon: "artboard", shortcut: "A", pressed: pressedTool("artboard") }),
    action("note", edit, { label: "Note", icon: "note", shortcut: "N", pressed: pressedTool("note") }),
    action("pencil", edit, { label: "Pencil", icon: "pencil", shortcut: "P", pressed: pressedTool("pencil") }),
    action("text", framed(edit), { label: "Text", icon: "text", shortcut: "T" }),
    action("rect", framed(edit), { label: "Rectangle", icon: "rect", shortcut: "R" }),
    separator("separator-insert"),
    action("comment", controls.comment, {
      label: "Add comment",
      icon: "chat",
      shortcut: "C",
      pressed: picking || composing,
    }),
  ]);
}

export const canvasBarFew = (items: readonly CanvasBarItem[]): boolean => items.length > 0 && items.length < 6;

export type CanvasKeyAction =
  | { readonly kind: "tool"; readonly tool: CanvasTool }
  | { readonly kind: "add"; readonly node: "text" | "rect" }
  | { readonly kind: "comment" }
  | { readonly kind: "properties" }
  | { readonly kind: "play" };

const KEY_TOOL: Readonly<Record<string, { readonly id: string; readonly tool: CanvasTool }>> = {
  v: { id: "select", tool: "select" },
  h: { id: "pan", tool: "hand" },
  a: { id: "artboard", tool: "artboard" },
  n: { id: "note", tool: "note" },
  p: { id: "pencil", tool: "pencil" },
};

export function canvasKeyActionOf(
  event: ToolShortcutEvent,
  items: readonly CanvasBarItem[],
  playEnabled: boolean,
): CanvasKeyAction | null {
  if (event.defaultPrevented === true || event.isComposing === true || event.repeat === true) return null;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return null;
  if (typingSurface(event.target)) return null;
  const enabled = new Set(
    items.filter((item) => item.type === "action" && item.control.kind === "enabled").map((item) => item.id),
  );
  const key = event.key.toLowerCase();
  const tool = KEY_TOOL[key];
  if (tool !== undefined) {
    if (enabled.has(tool.id)) return { kind: "tool", tool: tool.tool };
    if (key === "p" && playEnabled) return { kind: "play" };
    return null;
  }
  if (key === "t") return enabled.has("text") ? { kind: "add", node: "text" } : null;
  if (key === "r") return enabled.has("rect") ? { kind: "add", node: "rect" } : null;
  if (key === "c") return enabled.has("comment") ? { kind: "comment" } : null;
  if (key === "i") return { kind: "properties" };
  return null;
}

export type CanvasPlayKeyAction =
  { readonly kind: "step"; readonly delta: -1 | 1 } | { readonly kind: "full" } | { readonly kind: "comment" };

export type CanvasPlayKeyOptions = {
  readonly previous: boolean;
  readonly next: boolean;
  readonly full: boolean;
  readonly comment: boolean;
};

const playKeyBlocked = (event: ToolShortcutEvent): boolean => {
  if (event.defaultPrevented === true || event.isComposing === true || event.repeat === true) return true;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return true;
  return typingSurface(event.target);
};

const playStepDeltaOf = (key: string): -1 | 1 | 0 => {
  if (key === "ArrowRight" || key === "PageDown") return 1;
  if (key === "ArrowLeft" || key === "PageUp") return -1;
  return 0;
};

export function canvasPlayKeyActionOf(
  event: ToolShortcutEvent,
  options: CanvasPlayKeyOptions,
): CanvasPlayKeyAction | null {
  if (playKeyBlocked(event)) return null;
  const key = event.key.toLowerCase();
  if (key === "f") return options.full ? { kind: "full" } : null;
  if (key === "c") return options.comment ? { kind: "comment" } : null;
  const delta = playStepDeltaOf(event.key);
  if (delta === 1) return options.next ? { kind: "step", delta } : null;
  if (delta === -1) return options.previous ? { kind: "step", delta } : null;
  return null;
}
