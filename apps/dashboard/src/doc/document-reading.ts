import type { ArtifactPhase } from "@artiflow/domain/artifact-controls";

import { editorSearch, type EditorSearchParams } from "../lib/route-search.ts";

export const documentEditorPhase = (input: { loading: boolean; pinned: boolean; empty: boolean }): ArtifactPhase =>
  input.loading ? "loading" : input.pinned ? "old-version" : input.empty ? "empty" : "ready";

export const documentEffectiveEditing = (input: { readOnly: boolean; reading: boolean }): boolean =>
  !input.readOnly && !input.reading;

export const documentIdleActive = (input: {
  reading: boolean;
  panelOpen: boolean;
  menuOpen: boolean;
  hasSelection: boolean;
  commentSelection: boolean;
  overlayOpen: boolean;
}): boolean =>
  input.reading &&
  !input.panelOpen &&
  !input.menuOpen &&
  !input.hasSelection &&
  !input.commentSelection &&
  !input.overlayOpen;

export const documentPanelShown = (panel: string | null, reading: boolean): boolean =>
  !(reading && panel === "suggestions");

export const editorRouteSearch = (input: {
  tabId: string;
  revision: string | null;
  reading: boolean;
}): EditorSearchParams =>
  editorSearch({ tab: input.tabId, revision: input.revision, view: input.reading ? "read" : null });

export const readingNavigation = (input: { tabId: string; revision: string | null; next: boolean }) => ({
  search: editorRouteSearch({ tabId: input.tabId, revision: input.revision, reading: input.next }),
  replace: !input.next,
  resetScroll: false,
});
