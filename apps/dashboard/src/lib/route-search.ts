import type { AdminRole, AdminUserFilter, AdminUserMethod, AdminUserStatus } from "../admin/admin-users-client.ts";
import { ARTIFACT_KINDS, type ArtifactKind } from "@artiflow/domain/kinds";
import { ARTBOARD_VIEWPORT_WIDTHS, type ArtboardViewportWidth } from "@artiflow/domain/scene";
import { DEFAULT_ARTBOARD_VIEWPORT, parseSceneLink, sceneViewHref, type SceneLink } from "@artiflow/domain/scene-link";
import { DEFAULT_TAB_ID, isTabId } from "./viewer-tabs.ts";

export type LibraryFilter = "all" | "mine" | "shared";
export type LibraryKindFilter = "all" | ArtifactKind;
export type LibrarySearch = { filter: LibraryFilter; kind: LibraryKindFilter };
export type LibrarySearchParams = Partial<LibrarySearch>;
export type AdminUsersSearchParams = Partial<AdminUserFilter>;
export type EditorSearch = { tab?: string; revision?: string; view?: "read"; embed?: "1" };
export type EditorSearchParams = EditorSearch;
export type EditorSearchInput = {
  tab?: string | null;
  revision?: string | null;
  view?: "read" | null;
  embed?: "1" | 1 | null;
};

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
  view?: "play";
  frame?: string;
  width?: ArtboardViewportWidth;
  page?: string;
  revision?: string;
  compare?: string;
  embed?: "1";
};
export type CanvasSearchParams = Partial<CanvasSearch>;
export type CanvasSearchInput = {
  view?: "canvas" | "play" | null;
  frame?: string | null;
  page?: string | null;
  width?: ArtboardViewportWidth | number | string | null;
  revision?: string | null;
  compare?: string | null;
  embed?: "1" | 1 | null;
};
export type CanvasRoute = {
  view: "canvas" | "play";
  frame: string | null;
  page: string | null;
  width: ArtboardViewportWidth;
  revision: string | null;
  compare: string | null;
  embed?: "1" | null;
};
export type DeckSearch = { frame?: string; revision?: string; compare?: string; embed?: "1" };
export type DeckSearchParams = Partial<DeckSearch>;
export type DeckSearchInput = {
  frame?: string | null;
  revision?: string | null;
  compare?: string | null;
  embed?: "1" | 1 | null;
};
export type ViewSearch = { revision?: string; view?: "focus"; embed?: "1" };
export type ViewSearchParams = Partial<ViewSearch>;
export type ViewSearchInput = { revision?: string | null; embed?: "1" | 1 | null };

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

function searchValue(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value : null;
}

function embedOf(value: unknown): "1" | null {
  return value === "1" || value === 1 ? "1" : null;
}

function searchGetter(search: Record<string, unknown>): { get(name: string): string | null } {
  return {
    get(name: string): string | null {
      return searchValue(search[name]);
    },
  };
}

function focusWidthOf(value: unknown): ArtboardViewportWidth {
  const text = searchValue(value)?.trim() ?? "";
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

function revisionOf(value: unknown): string | null {
  const id = focusFrameOf(value);
  return id === "" ? null : id;
}

function linkOf(search: Record<string, unknown>): SceneLink {
  return parseSceneLink(searchGetter(search));
}

export function legacyPresentOf(search: string | Record<string, unknown>): string | null {
  const raw =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("present")
      : typeof search.present === "string"
        ? search.present
        : null;
  if (raw === null) return null;
  const id = focusFrameOf(raw);
  return id === "" ? null : id;
}

export function parseCanvasSearch(search: Record<string, unknown>): CanvasSearch {
  const link = linkOf(search);
  const present = legacyPresentOf(search);
  const inheritedPlay = link.view === "canvas" && present !== null;
  const rawView = inheritedPlay ? "play" : link.view;
  const view = rawView === "focus" ? "play" : rawView;
  const frameId = inheritedPlay ? present : link.frameId;
  const parsed: CanvasSearch = {};
  const embed = embedOf(search.embed);
  if (embed !== null) parsed.embed = embed;
  const revision = revisionOf(search.revision);
  if (revision !== null) parsed.revision = revision;
  const compare = revision === null ? null : revisionOf(search.compare);
  if (compare !== null) parsed.compare = compare;
  if (link.page !== null) parsed.page = link.page;
  if (view === "play") {
    if (frameId === null) return parsed;
    parsed.view = "play";
    parsed.frame = frameId;
    parsed.width = link.width ?? focusWidthOf(search.width);
    return parsed;
  }
  if (frameId !== null) parsed.frame = frameId;
  return parsed;
}

export function presentMigrationOf(search: Record<string, unknown>): CanvasSearch | null {
  if (legacyPresentOf(search) === null) return null;
  const rest = { ...search };
  delete rest.present;
  const kept = parseCanvasSearch(rest);
  if (kept.view === "play") return kept;
  const present = legacyPresentOf(search);
  return parseCanvasSearch({ ...rest, view: "play", frame: present });
}

export function canvasRouteOf(search: CanvasSearch): CanvasRoute {
  return {
    view: search.view ?? "canvas",
    frame: search.frame ?? null,
    page: search.page ?? null,
    width: search.width ?? DEFAULT_ARTBOARD_VIEWPORT,
    revision: search.revision ?? null,
    compare: search.compare ?? null,
    embed: search.embed ?? null,
  };
}

export function parseViewSearch(search: Record<string, unknown>): ViewSearch {
  const revision = revisionOf(search.revision);
  const parsed: ViewSearch = {};
  if (revision !== null) parsed.revision = revision;
  if (search.view === "focus") parsed.view = "focus";
  const embed = embedOf(search.embed);
  if (embed !== null) parsed.embed = embed;
  return parsed;
}

export function viewSearch(input: ViewSearchInput = {}): ViewSearchParams {
  return parseViewSearch({
    ...(input.revision === undefined || input.revision === null ? {} : { revision: input.revision }),
    ...(input.embed === undefined || input.embed === null ? {} : { embed: input.embed }),
  });
}

export function parseDeckSearch(search: Record<string, unknown>): DeckSearch {
  const frame = focusFrameOf(search.frame);
  const revision = revisionOf(search.revision);
  const parsed: DeckSearch = {};
  if (frame !== "") parsed.frame = frame;
  if (revision !== null) parsed.revision = revision;
  const compare = revision === null ? null : revisionOf(search.compare);
  if (compare !== null) parsed.compare = compare;
  const embed = embedOf(search.embed);
  if (embed !== null) parsed.embed = embed;
  return parsed;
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
  const parsed: EditorSearch = {};
  if (typeof search.tab === "string" && isTabId(search.tab)) parsed.tab = search.tab;
  const revision = revisionOf(search.revision);
  if (revision !== null) parsed.revision = revision;
  if (search.view === "read") parsed.view = "read";
  const embed = embedOf(search.embed);
  if (embed !== null) parsed.embed = embed;
  return parsed;
}

export function editorTabSearch(tabId: string): EditorSearchParams {
  return isTabId(tabId) && tabId !== DEFAULT_TAB_ID ? { tab: tabId } : {};
}

export function editorSearch(input: EditorSearchInput = {}): EditorSearchParams {
  const parsed = parseEditorSearch({
    ...(input.tab === undefined || input.tab === null ? {} : { tab: input.tab }),
    ...(input.revision === undefined || input.revision === null ? {} : { revision: input.revision }),
    ...(input.view === undefined || input.view === null ? {} : { view: input.view }),
    ...(input.embed === undefined || input.embed === null ? {} : { embed: input.embed }),
  });
  const written: EditorSearchParams = {};
  if (parsed.tab !== undefined && parsed.tab !== DEFAULT_TAB_ID) written.tab = parsed.tab;
  if (parsed.revision !== undefined) written.revision = parsed.revision;
  if (parsed.view !== undefined) written.view = parsed.view;
  if (parsed.embed !== undefined) written.embed = parsed.embed;
  return written;
}

export function librarySearch(filter: LibraryFilter, kind: LibraryKindFilter = "all"): LibrarySearchParams {
  const search: LibrarySearchParams = {};
  if (filter !== "all") search.filter = filter;
  if (kind !== "all") search.kind = kind;
  return search;
}

export function canvasSearch(input: CanvasSearchInput = {}): CanvasSearchParams {
  const search = parseCanvasSearch({
    ...(input.view === undefined || input.view === null || input.view === "canvas" ? {} : { view: input.view }),
    ...(input.frame === undefined || input.frame === null ? {} : { frame: input.frame }),
    ...(input.page === undefined || input.page === null ? {} : { page: input.page }),
    ...(input.width === undefined || input.width === null ? {} : { width: input.width }),
    ...(input.revision === undefined || input.revision === null ? {} : { revision: input.revision }),
    ...(input.compare === undefined || input.compare === null ? {} : { compare: input.compare }),
    ...(input.embed === undefined || input.embed === null ? {} : { embed: input.embed }),
  });
  const href = sceneViewHref("/surface", {
    view: search.view ?? "canvas",
    frameId: search.frame ?? null,
    width: search.view === undefined ? null : (search.width ?? null),
    page: search.page ?? null,
  });
  const query = new URLSearchParams(href.includes("?") ? href.slice(href.indexOf("?") + 1) : "");
  const written: CanvasSearchParams = {};
  const frame = query.get("frame");
  const view = query.get("view");
  const width = query.get("width");
  const page = query.get("page");
  if (frame !== null) written.frame = frame;
  if (view === "play") written.view = "play";
  if (width !== null) {
    const parsed = ARTBOARD_VIEWPORT_WIDTHS.find((candidate) => String(candidate) === width);
    if (parsed !== undefined) written.width = parsed;
  }
  if (page !== null) written.page = page;
  if (search.revision !== undefined) written.revision = search.revision;
  if (search.compare !== undefined) written.compare = search.compare;
  if (search.embed !== undefined) written.embed = search.embed;
  return written;
}

export function deckSearch(frame: string | null): DeckSearchParams;
export function deckSearch(input: DeckSearchInput): DeckSearchParams;
export function deckSearch(input: string | null | DeckSearchInput): DeckSearchParams {
  if (typeof input !== "object" || input === null) return parseDeckSearch({ frame: input ?? undefined });
  return parseDeckSearch({
    ...(input.frame === undefined || input.frame === null ? {} : { frame: input.frame }),
    ...(input.revision === undefined || input.revision === null ? {} : { revision: input.revision }),
    ...(input.compare === undefined || input.compare === null ? {} : { compare: input.compare }),
    ...(input.embed === undefined || input.embed === null ? {} : { embed: input.embed }),
  });
}

export function adminUsersSearch(filter: AdminUserFilter): AdminUsersSearchParams {
  const search: AdminUsersSearchParams = { page: filter.page };
  if (filter.search !== "") search.search = filter.search;
  if (filter.role !== null) search.role = filter.role;
  if (filter.status !== null) search.status = filter.status;
  if (filter.method !== null) search.method = filter.method;
  return search;
}
