import type { SuggestionOverlay } from "../../viewer-suggestions.ts";
import type { SuggestionWidget, SuggestionWidgetRenderer } from "./suggestion-marks.ts";

/** Paints one proposal as a read-only block under or over the draft text it targets. */
export const suggestionWidget: SuggestionWidgetRenderer = (
  overlay: SuggestionOverlay,
  proposed: string,
): SuggestionWidget => {
  const build = () => {
    const element = document.createElement("div");
    element.className = "af-suggest-ins";
    element.dataset.suggestionId = overlay.suggestionId;
    element.contentEditable = "false";
    const label = document.createElement("span");
    label.className = "af-suggest-label";
    label.textContent = `Suggested · ${overlay.suggestionId}`;
    const body = document.createElement("span");
    body.className = "af-suggest-body";
    body.textContent = proposed;
    element.append(label, body);
    return element;
  };
  return build;
};
