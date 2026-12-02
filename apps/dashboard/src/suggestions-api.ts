import { manageRequest } from "./auth-client.ts";

export type SuggestionStatus = "open" | "accepted" | "rejected" | "withdrawn";
export type SuggestionVerdict = "accept" | "reject" | "withdraw";

export type SuggestionBlock = { blockId: string; op: string; markdown: string | null };

export type Suggestion = {
  id: string;
  status: SuggestionStatus;
  authorKind: string;
  authorId: string;
  createdAt: string;
  asOf: string;
  blocks: SuggestionBlock[];
};

export type SuggestionList = { artifactId: string; suggestions: Suggestion[] };

export type BlockSuggestion = {
  id: string;
  op: string;
  markdown: string | null;
  placement: "before" | "after" | null;
};

export type DocumentViewBlock = {
  id: string;
  kind: string;
  line: number;
  endLine: number;
  hash: string;
  rev: number;
  text: string;
  truncated: boolean;
  intent: string | null;
  suggestion: BlockSuggestion | null;
};

export type DocumentView = { artifactId: string; seq: number; kind: string; blocks: DocumentViewBlock[] };

export type SuggestionApplied = {
  seq: number;
  blocks: { id: string; line: number; endLine: number; hash: string; rev: number }[];
  deletedBlocks: string[];
  notices: { code: string; ids?: string[] }[];
};

export type DecidedSuggestion = { artifactId: string; suggestion: Suggestion; applied: SuggestionApplied | null };

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const STATUSES: readonly string[] = ["open", "accepted", "rejected", "withdrawn"];

const changedBlock = (value: unknown): SuggestionApplied["blocks"][number] | null => {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    !Number.isSafeInteger(value.line) ||
    !Number.isSafeInteger(value.endLine) ||
    typeof value.hash !== "string" ||
    !Number.isSafeInteger(value.rev)
  )
    return null;
  return {
    id: value.id,
    line: value.line as number,
    endLine: value.endLine as number,
    hash: value.hash,
    rev: value.rev as number,
  };
};

const notice = (value: unknown): SuggestionApplied["notices"][number] | null => {
  if (!record(value) || typeof value.code !== "string") return null;
  const ids = value.ids;
  if (ids === undefined) return { code: value.code };
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) return null;
  return { code: value.code, ids: ids as string[] };
};

const suggestionBlock = (value: unknown): SuggestionBlock | null => {
  if (!record(value) || typeof value.blockId !== "string" || !record(value.op) || typeof value.op.op !== "string")
    return null;
  const markdown = value.op.markdown;
  return {
    blockId: value.blockId,
    op: value.op.op,
    markdown: typeof markdown === "string" ? markdown : null,
  };
};

export function parseSuggestion(value: unknown): Suggestion | null {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    value.id === "" ||
    typeof value.status !== "string" ||
    !STATUSES.includes(value.status) ||
    typeof value.authorKind !== "string" ||
    typeof value.authorId !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.asOf !== "string" ||
    !Array.isArray(value.blocks)
  )
    return null;
  const blocks = value.blocks.map(suggestionBlock);
  return blocks.every((block) => block !== null)
    ? {
        id: value.id,
        status: value.status as SuggestionStatus,
        authorKind: value.authorKind,
        authorId: value.authorId,
        createdAt: value.createdAt,
        asOf: value.asOf,
        blocks: blocks as SuggestionBlock[],
      }
    : null;
}

export function parseSuggestionList(value: unknown): SuggestionList | null {
  if (!record(value) || typeof value.artifactId !== "string" || !Array.isArray(value.suggestions)) return null;
  const suggestions = value.suggestions.map(parseSuggestion);
  return suggestions.every((row) => row !== null)
    ? { artifactId: value.artifactId, suggestions: suggestions as Suggestion[] }
    : null;
}

const blockSuggestion = (value: unknown): BlockSuggestion | null => {
  if (!record(value) || typeof value.id !== "string" || typeof value.op !== "string") return null;
  const markdown = value.markdown;
  if (markdown !== undefined && typeof markdown !== "string") return null;
  const placement = value.placement;
  if (placement !== undefined && placement !== "before" && placement !== "after") return null;
  return {
    id: value.id,
    op: value.op,
    markdown: typeof markdown === "string" ? markdown : null,
    placement: placement === "before" || placement === "after" ? placement : null,
  };
};

const viewBlock = (value: unknown): DocumentViewBlock | null => {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    typeof value.kind !== "string" ||
    !Number.isSafeInteger(value.line) ||
    !Number.isSafeInteger(value.endLine) ||
    typeof value.hash !== "string" ||
    !Number.isSafeInteger(value.rev) ||
    typeof value.text !== "string"
  )
    return null;
  const intent = value.intent;
  if (intent !== undefined && typeof intent !== "string") return null;
  const truncated = value.truncated;
  if (truncated !== undefined && truncated !== true) return null;
  const suggestion = value.suggestion === undefined ? null : blockSuggestion(value.suggestion);
  if (value.suggestion !== undefined && suggestion === null) return null;
  return {
    id: value.id,
    kind: value.kind,
    line: value.line as number,
    endLine: value.endLine as number,
    hash: value.hash,
    rev: value.rev as number,
    text: value.text,
    truncated: truncated === true,
    intent: typeof intent === "string" ? intent : null,
    suggestion,
  };
};

export function parseDocumentView(value: unknown): DocumentView | null {
  if (
    !record(value) ||
    typeof value.artifactId !== "string" ||
    !Number.isSafeInteger(value.seq) ||
    typeof value.kind !== "string" ||
    !Array.isArray(value.blocks)
  )
    return null;
  const blocks = value.blocks.map(viewBlock);
  return blocks.every((block) => block !== null)
    ? {
        artifactId: value.artifactId,
        seq: value.seq as number,
        kind: value.kind,
        blocks: blocks as DocumentViewBlock[],
      }
    : null;
}

const appliedOf = (value: unknown): SuggestionApplied | null => {
  if (
    !record(value) ||
    !Number.isSafeInteger(value.seq) ||
    !Array.isArray(value.blocks) ||
    !Array.isArray(value.deletedBlocks) ||
    !Array.isArray(value.notices)
  )
    return null;
  const blocks = value.blocks.map(changedBlock);
  const notices = value.notices.map(notice);
  if (blocks.some((block) => block === null) || notices.some((row) => row === null)) return null;
  if (value.deletedBlocks.some((id) => typeof id !== "string")) return null;
  return {
    seq: value.seq as number,
    blocks: blocks as SuggestionApplied["blocks"],
    deletedBlocks: value.deletedBlocks as string[],
    notices: notices as SuggestionApplied["notices"],
  };
};

export function parseDecidedSuggestion(value: unknown): DecidedSuggestion | null {
  if (!record(value) || typeof value.artifactId !== "string") return null;
  const suggestion = parseSuggestion(value.suggestion);
  if (suggestion === null) return null;
  if (value.applied === undefined || value.applied === null)
    return { artifactId: value.artifactId, suggestion, applied: null };
  const applied = appliedOf(value.applied);
  return applied === null ? null : { artifactId: value.artifactId, suggestion, applied };
}

const DECIDE_MESSAGES: Record<string, string> = {
  stale_block: "That block changed since the suggestion was written, so accepting it would overwrite newer work.",
  stale_suggestion: "The suggestion changed since this page loaded. Reload it and decide again.",
  suggestion_is_not_open: "This suggestion was already decided. Reload the document to see its outcome.",
  suggestion_not_found: "This suggestion is no longer available on this document.",
  verdict_invalid: "A decision is either accept, reject or withdraw.",
  as_of_invalid: "The suggestion version was not readable.",
  forbidden: "You can read this document but not decide its suggestions.",
};

export const decideMessage = (code: string): string | undefined => DECIDE_MESSAGES[code];

const path = (id: string, suffix = ""): string => `/api/artifacts/${encodeURIComponent(id)}${suffix}`;

const withParams = (url: string, params: Record<string, string>): string =>
  `${url}?${Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&")}`;

export const listSuggestions = (id: string, tabId: string, status?: SuggestionStatus) =>
  manageRequest(
    withParams(path(id, "/suggestions"), status === undefined ? { tabId } : { tabId, status }),
    "GET",
    parseSuggestionList,
  );

export const documentView = (id: string, tabId: string) =>
  manageRequest(withParams(path(id, "/document-view"), { tabId }), "GET", parseDocumentView);

export const decideSuggestion = (
  id: string,
  suggestionId: string,
  verdict: SuggestionVerdict,
  tabId: string,
  asOf?: string,
) =>
  manageRequest(
    path(id, `/suggestions/${encodeURIComponent(suggestionId)}/decide`),
    "POST",
    parseDecidedSuggestion,
    asOf === undefined ? { verdict, tabId } : { verdict, asOf, tabId },
  );
