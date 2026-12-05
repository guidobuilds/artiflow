export type CanvasTool = "select" | "hand" | "artboard" | "note" | "pencil";

export const CANVAS_TOOLS: readonly CanvasTool[] = ["select", "hand", "artboard", "note", "pencil"];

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
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
};

const typingSurface = (target: unknown): boolean => {
  if (typeof target !== "object" || target === null) return false;
  const closest = (target as { closest?: unknown }).closest;
  if (typeof closest !== "function") return false;
  return closest.call(target, "input, textarea, select, [contenteditable]") !== null;
};

export const toolShortcut = (event: ToolShortcutEvent): CanvasTool | null => {
  if (event.defaultPrevented === true || event.isComposing === true) return null;
  if (event.metaKey === true || event.ctrlKey === true || event.altKey === true || event.shiftKey === true) return null;
  if (typingSurface(event.target)) return null;
  const tool = TOOL_BY_KEY[event.key.toLowerCase()];
  return tool !== undefined && VISIBLE_TOOLS.includes(tool) ? tool : null;
};
