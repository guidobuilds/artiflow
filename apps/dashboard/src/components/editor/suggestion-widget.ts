import type { SuggestionOverlay } from "../../viewer-suggestions.ts";
import type { SuggestionWidget, SuggestionWidgetRenderer } from "./suggestion-marks.ts";

export const suggestionWidget: SuggestionWidgetRenderer =
  (overlay: SuggestionOverlay, proposed: string): SuggestionWidget =>
  () => {
    const element = document.createElement("ins");
    element.className = "af-suggest-ins";
    element.dataset.suggestionId = overlay.suggestionId;
    element.contentEditable = "false";
    element.textContent = proposed;
    return element;
  };
