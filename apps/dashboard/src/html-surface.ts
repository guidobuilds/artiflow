import { editsDocumentInApp, editsSceneInApp, presentsSlides, rendersSandboxedHtml } from "@artiflow/domain/kinds";

import { canvasSearch, deckSearch, type CanvasSearchParams, type DeckSearchParams } from "./route-search.ts";

export type ViewHandoff =
  | { readonly to: "/canvas/$artifactId"; readonly search: CanvasSearchParams }
  | { readonly to: "/deck/$artifactId"; readonly search: DeckSearchParams }
  | { readonly to: "/edit/$artifactId"; readonly search: Record<string, never> };

export function viewHandoffOf(kind: string, revision: string | null): ViewHandoff | null {
  if (editsSceneInApp(kind)) return { to: "/canvas/$artifactId", search: canvasSearch({ revision }) };
  if (presentsSlides(kind)) return { to: "/deck/$artifactId", search: deckSearch({ revision }) };
  if (editsDocumentInApp(kind)) return { to: "/edit/$artifactId", search: {} };
  return null;
}

export const viewsHtmlInApp = (kind: string): boolean => rendersSandboxedHtml(kind);

export function editingTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as {
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
    tagName?: string;
  };
  if (node.isContentEditable === true) return true;
  if (typeof node.closest === "function")
    return node.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']") !== null;
  const tag = typeof node.tagName === "string" ? node.tagName.toLowerCase() : "";
  return tag === "input" || tag === "textarea" || tag === "select";
}

export function focusKeyOf(
  event: {
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
  },
  focused: boolean,
): "enter" | "exit" | "ignore" {
  if (event.key === "Escape") return focused ? "exit" : "ignore";
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return "ignore";
  if (event.key !== "f" && event.key !== "F") return "ignore";
  if (editingTarget(event.target)) return "ignore";
  return focused ? "exit" : "enter";
}
