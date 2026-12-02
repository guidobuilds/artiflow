import type { DocumentView, Suggestion } from "./suggestions-api.ts";

export const PENDING_MARKER = "[!pending]";

export function pendingIntentOf(blockText: string): string | undefined {
  const [head = "", ...rest] = blockText.split("\n");
  const opening = head.trimStart();
  if (!opening.startsWith(PENDING_MARKER)) return undefined;
  return [opening.slice(PENDING_MARKER.length), ...rest]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");
}

const OP_LABELS: Record<string, string> = {
  replace: "Replace",
  insert: "Insert",
  delete: "Delete",
  move: "Move",
};

export const suggestionOpLabel = (op: string): string => OP_LABELS[op] ?? op;

const AUTHOR_LABELS: Record<string, string> = { person: "Person", agent: "Agent" };

export const suggestionAuthorLabel = (authorKind: string): string => AUTHOR_LABELS[authorKind] ?? authorKind;

export function canWithdrawSuggestion(
  suggestion: Pick<Suggestion, "status" | "authorId">,
  userId: string | null,
): boolean {
  if (userId === null || userId === "") return false;
  return suggestion.status === "open" && suggestion.authorId === userId;
}

export const suggestionDay = (createdAt: string): string =>
  /^\d{4}-\d{2}-\d{2}/.test(createdAt) ? createdAt.slice(0, 10) : "date unknown";

export type SuggestionEntry = {
  suggestionId: string;
  asOf: string;
  authorKind: string;
  authorLabel: string;
  createdAt: string;
  day: string;
  blockId: string;
  op: string;
  opLabel: string;
  markdown: string | null;
  line: number | null;
};

export function suggestionRows(suggestions: readonly Suggestion[], view: DocumentView | null): SuggestionEntry[] {
  const lines = new Map<string, number>();
  for (const block of view?.blocks ?? []) lines.set(block.id, block.line);
  return suggestions.flatMap((suggestion) =>
    suggestion.blocks.map((block) => ({
      suggestionId: suggestion.id,
      asOf: suggestion.asOf,
      authorKind: suggestion.authorKind,
      authorLabel: suggestionAuthorLabel(suggestion.authorKind),
      createdAt: suggestion.createdAt,
      day: suggestionDay(suggestion.createdAt),
      blockId: block.blockId,
      op: block.op,
      opLabel: suggestionOpLabel(block.op),
      markdown: block.markdown,
      line: lines.get(block.blockId) ?? null,
    })),
  );
}
