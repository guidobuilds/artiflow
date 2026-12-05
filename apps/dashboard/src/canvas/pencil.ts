import type { PathNode, Scene, SceneCanvasNode, SceneFrame, SceneNode } from "@artiflow/domain/scene";

export type StrokePoint = { readonly x: number; readonly y: number };

export const STROKE_TOLERANCE = 1.5;
export const STROKE_MAX_POINTS = 500;
export const STROKE_MIN_LENGTH = 3;
export const STROKE_COLOR = "#111111";
export const STROKE_WIDTH = 3;
export const STROKE_MIN_WIDTH = 1;
export const STROKE_MAX_WIDTH = 24;

const NO_OFFSET: StrokePoint = { x: 0, y: 0 };

const round2 = (value: number): number => (Number.isFinite(value) ? Math.round(value * 100) / 100 : 0);

const segment = (value: number): string => String(round2(value));

const clampWidth = (value: number): number =>
  Math.min(STROKE_MAX_WIDTH, Math.max(STROKE_MIN_WIDTH, Math.round(Number.isFinite(value) ? value : STROKE_WIDTH)));

const distanceToSegment = (point: StrokePoint, start: StrokePoint, end: StrokePoint): number => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = dx * dx + dy * dy;
  if (length === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const at = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / length));
  return Math.hypot(point.x - (start.x + at * dx), point.y - (start.y + at * dy));
};

const distinct = (points: readonly StrokePoint[]): StrokePoint[] =>
  points.filter((point, at) => at === 0 || point.x !== points[at - 1]?.x || point.y !== points[at - 1]?.y);

export function strokeLength(points: readonly StrokePoint[]): number {
  let total = 0;
  for (let at = 1; at < points.length; at += 1) {
    const previous = points[at - 1];
    const current = points[at];
    if (previous === undefined || current === undefined) continue;
    total += Math.hypot(current.x - previous.x, current.y - previous.y);
  }
  return total;
}

export function simplifyStroke(points: readonly StrokePoint[], tolerance: number): StrokePoint[] {
  const drawing = distinct(points);
  const limit = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0;
  if (drawing.length <= 2 || limit === 0) return drawing;
  const keep = drawing.map(() => false);
  keep[0] = true;
  keep[drawing.length - 1] = true;
  const pending: [number, number][] = [[0, drawing.length - 1]];
  while (pending.length > 0) {
    const span = pending.pop();
    if (span === undefined) break;
    const [first, last] = span;
    const start = drawing[first];
    const end = drawing[last];
    if (start === undefined || end === undefined || last - first < 2) continue;
    let index = -1;
    let worst = limit;
    for (let at = first + 1; at < last; at += 1) {
      const current = drawing[at];
      if (current === undefined) continue;
      const distance = distanceToSegment(current, start, end);
      if (distance > worst) {
        worst = distance;
        index = at;
      }
    }
    if (index === -1) continue;
    keep[index] = true;
    pending.push([first, index], [index, last]);
  }
  return drawing.filter((_, at) => keep[at] === true);
}

const pointAt = (point: StrokePoint, offset: StrokePoint): string =>
  `${segment(point.x - offset.x)} ${segment(point.y - offset.y)}`;

export function strokePathData(points: readonly StrokePoint[], offset: StrokePoint = NO_OFFSET): string {
  const drawing = distinct(points);
  const first = drawing[0];
  if (first === undefined) return "";
  const start = `M ${pointAt(first, offset)}`;
  if (drawing.length === 1) return start;
  if (drawing.length === 2) {
    const second = drawing[1];
    return second === undefined ? start : `${start} L ${pointAt(second, offset)}`;
  }
  let d = start;
  for (let at = 1; at < drawing.length - 1; at += 1) {
    const control = drawing[at];
    const next = drawing[at + 1];
    if (control === undefined || next === undefined) continue;
    const middle = { x: (control.x + next.x) / 2, y: (control.y + next.y) / 2 };
    d += ` Q ${pointAt(control, offset)} ${pointAt(middle, offset)}`;
  }
  const last = drawing[drawing.length - 1];
  return last === undefined ? d : `${d} L ${pointAt(last, offset)}`;
}

export type StrokeNodeOptions = {
  readonly id: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly page?: string | null;
};

export function strokeNode(points: readonly StrokePoint[], options: StrokeNodeOptions): PathNode & { page?: string } {
  const drawing = distinct(points).length === 0 ? [{ x: 0, y: 0 }] : distinct(points);
  const strokeWidth = clampWidth(options.strokeWidth ?? STROKE_WIDTH);
  const margin = strokeWidth / 2;
  const xs = drawing.map((point) => point.x);
  const ys = drawing.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  const x = round2(left - margin);
  const y = round2(top - margin);
  const node: PathNode & { page?: string } = {
    id: options.id,
    type: "path",
    x,
    y,
    w: Math.max(1, round2(right - left + strokeWidth)),
    h: Math.max(1, round2(bottom - top + strokeWidth)),
    d: strokePathData(drawing, { x, y }),
    stroke: options.stroke !== undefined && options.stroke.trim() !== "" ? options.stroke : STROKE_COLOR,
    strokeWidth,
  };
  const page = options.page ?? null;
  if (page !== null && page !== "") node.page = page;
  return node;
}

export function addCanvasNode(scene: Scene, node: SceneCanvasNode): Scene {
  const nodes = scene.nodes ?? [];
  if (nodes.some((candidate) => candidate.id === node.id)) return scene;
  return { ...scene, nodes: [...nodes, node] };
}

export type StrokePatch = { readonly stroke?: string; readonly strokeWidth?: number };

const paintedStroke = (
  node: SceneNode,
  nodeId: string,
  patch: { stroke: string | undefined; strokeWidth: number | undefined },
): SceneNode => {
  if (node.id !== nodeId || node.type !== "path") return node;
  const next: PathNode = { ...node };
  if (patch.stroke !== undefined && patch.stroke !== "") next.stroke = patch.stroke;
  if (patch.strokeWidth !== undefined) next.strokeWidth = patch.strokeWidth;
  return next;
};

export function updateStrokeNode(scene: Scene, nodeId: string, patch: StrokePatch): Scene {
  const stroke = patch.stroke?.trim();
  const strokeWidth =
    patch.strokeWidth === undefined || !Number.isFinite(patch.strokeWidth) ? undefined : clampWidth(patch.strokeWidth);
  if (stroke === undefined && strokeWidth === undefined) return scene;
  const paint = { stroke: stroke === "" ? undefined : stroke, strokeWidth };
  const replace = (nodes: readonly SceneNode[]): readonly SceneNode[] =>
    nodes.map((node) => paintedStroke(node, nodeId, paint));
  const touched = (nodes: readonly SceneNode[], next: readonly SceneNode[]): boolean =>
    next.some((node, at) => node !== nodes[at]);
  const loose = scene.nodes === undefined ? undefined : replace(scene.nodes);
  const touchedLoose = loose !== undefined && scene.nodes !== undefined && touched(scene.nodes, loose);
  let touchedFrames = false;
  const frames: SceneFrame[] = scene.frames.map((frame) => {
    const current = Array.isArray(frame.nodes) ? frame.nodes : null;
    if (current === null) return frame;
    const nodes = replace(current);
    if (!touched(current, nodes)) return frame;
    touchedFrames = true;
    return { ...frame, nodes: [...nodes] };
  });
  if (!touchedLoose && !touchedFrames) return scene;
  const withFrames = touchedFrames ? frames : scene.frames;
  return { ...scene, frames: withFrames, ...(touchedLoose && loose !== undefined ? { nodes: [...loose] } : {}) };
}
