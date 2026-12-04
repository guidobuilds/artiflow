import type { AdminRole, AdminUserFilter, AdminUserMethod, AdminUserStatus } from "./admin-users-client.ts";
import { ARTIFACT_KINDS, type ArtifactKind } from "@artiflow/domain/kinds";
import { ARTBOARD_VIEWPORT_WIDTHS, type ArtboardViewportWidth } from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT } from "@artiflow/domain/scene-link";
import { DEFAULT_TAB_ID, isTabId } from "./viewer-tabs.ts";

export type LibraryFilter = "all" | "mine" | "shared";
export type LibraryKindFilter = "all" | ArtifactKind;
export type LibrarySearch = { filter: LibraryFilter; kind: LibraryKindFilter };
export type LibrarySearchParams = Partial<LibrarySearch>;
export type AdminUsersSearchParams = Partial<AdminUserFilter>;
export type EditorSearch = { tab?: string };
export type EditorSearchParams = EditorSearch;

export const LIBRARY_FILTERS = ["all", "mine", "shared"] as const satisfies readonly LibraryFilter[];
export const LIBRARY_KINDS = ["all", ...ARTIFACT_KINDS] as const satisfies readonly LibraryKindFilter[];
export const ADMIN_ROLES = ["member", "administrator"] as const satisfies readonly AdminRole[];
export const ADMIN_STATUSES = ["active", "deactivated"] as const satisfies readonly AdminUserStatus[];
export const ADMIN_METHODS = [
  "credential",
  "google",
  "github",
  "artiflow",
] as const satisfies readonly AdminUserMethod[];
export const FIRST_ADMIN_USERS_FILTER: AdminUserFilter = {
  page: 1,
  search: "",
  role: null,
  status: null,
  method: null,
};

export type CanvasSearch = {
  present?: string;
  view?: "focus";
  frame?: string;
  width?: ArtboardViewportWidth;
};
export type CanvasSearchParams = Partial<CanvasSearch>;
export type CanvasFocusInput = {
  present?: string | null;
  view?: "focus" | null;
  frame?: string | null;
  width?: ArtboardViewportWidth | number | string | null;
};
export type DeckSearch = { frame?: string };
export type DeckSearchParams = Partial<DeckSearch>;

const FOCUS_FRAME_MAX = 200;

function memberOf<T extends string>(values: readonly T[], value: unknown): T | null {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : null;
}

function pageOf(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : FIRST_ADMIN_USERS_FILTER.page;
}

export function parseLibrarySearch(search: Record<string, unknown>): LibrarySearch {
  return {
    filter: memberOf(LIBRARY_FILTERS, search.filter) ?? "all",
    kind: memberOf(LIBRARY_KINDS, search.kind) ?? "all",
  };
}

function focusWidthOf(value: unknown): ArtboardViewportWidth {
  const text =
    typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  return ARTBOARD_VIEWPORT_WIDTHS.find((candidate) => String(candidate) === text) ?? DEFAULT_ARTBOARD_VIEWPORT;
}

function focusFrameOf(value: unknown): string {
  if (typeof value !== "string") return "";
  const frame = value.trim();
  if (frame === "" || frame.length > FOCUS_FRAME_MAX) return "";
  for (const character of frame) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return "";
  }
  return frame;
}

export function parseCanvasSearch(search: Record<string, unknown>): CanvasSearch {
  const present = typeof search.present === "string" ? search.present.trim() : "";
  const frame = focusFrameOf(search.frame);
  const focus = search.view === "focus" && frame !== "";
  const parsed: CanvasSearch = {};
  if (present !== "") parsed.present = present;
  if (focus) {
    parsed.view = "focus";
    parsed.frame = frame;
    parsed.width = focusWidthOf(search.width);
  }
  return parsed;
}

export function parseDeckSearch(search: Record<string, unknown>): DeckSearch {
  const frame = focusFrameOf(search.frame);
  return frame === "" ? {} : { frame };
}

export function parseAdminUsersSearch(search: Record<string, unknown>): AdminUserFilter {
  return {
    page: pageOf(search.page),
    search: typeof search.search === "string" ? search.search.trim() : "",
    role: memberOf(ADMIN_ROLES, search.role),
    status: memberOf(ADMIN_STATUSES, search.status),
    method: memberOf(ADMIN_METHODS, search.method),
  };
}

export function parseEditorSearch(search: Record<string, unknown>): EditorSearch {
  return typeof search.tab === "string" && isTabId(search.tab) ? { tab: search.tab } : {};
}

export function editorTabSearch(tabId: string): EditorSearchParams {
  return isTabId(tabId) && tabId !== DEFAULT_TAB_ID ? { tab: tabId } : {};
}

export function librarySearch(filter: LibraryFilter, kind: LibraryKindFilter = "all"): LibrarySearchParams {
  const search: LibrarySearchParams = {};
  if (filter !== "all") search.filter = filter;
  if (kind !== "all") search.kind = kind;
  return search;
}

export function canvasSearch(present: string | null): CanvasSearchParams;
export function canvasSearch(search: CanvasFocusInput): CanvasSearchParams;
export function canvasSearch(input: string | null | CanvasFocusInput): CanvasSearchParams {
  if (typeof input !== "object" || input === null) {
    const present = typeof input === "string" ? input.trim() : "";
    return present === "" ? {} : { present };
  }
  const present = typeof input.present === "string" ? input.present.trim() : "";
  const frame = focusFrameOf(input.frame);
  const search: CanvasSearchParams = {};
  if (present !== "") search.present = present;
  if (input.view === "focus" && frame !== "") {
    search.view = "focus";
    search.frame = frame;
    search.width = focusWidthOf(input.width);
  }
  return search;
}

export function deckSearch(frame: string | null): DeckSearchParams {
  const id = frame === null ? "" : focusFrameOf(frame);
  return id === "" ? {} : { frame: id };
}

export function adminUsersSearch(filter: AdminUserFilter): AdminUsersSearchParams {
  const search: AdminUsersSearchParams = { page: filter.page };
  if (filter.search !== "") search.search = filter.search;
  if (filter.role !== null) search.role = filter.role;
  if (filter.status !== null) search.status = filter.status;
  if (filter.method !== null) search.method = filter.method;
  return search;
}
