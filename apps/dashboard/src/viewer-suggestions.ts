import type { BlockSuggestion } from "./suggestions-api.ts";

export type SuggestionNode = { from: number; to: number; text: string };

export type SuggestionTarget = { text: string; occurrence?: number };

export type SuggestionOverlayKind = "replace" | "delete" | "insert";

export type SuggestionOverlay = {
  kind: SuggestionOverlayKind;
  suggestionId: string;
  op: string;
  current: string | null;
  proposed: string | null;
  placement: "before" | "after";
};

export const normalizeBlockText = (text: string): string => text.replace(/\s+/g, " ").trim();

export function chooseSuggestionNode(nodes: readonly SuggestionNode[], block: SuggestionTarget): SuggestionNode | null {
  const prefix = normalizeBlockText(block.text);
  if (prefix === "") return null;
  const occurrence = block.occurrence ?? 0;
  let seen = 0;
  for (const node of nodes) {
    if (!normalizeBlockText(node.text).startsWith(prefix)) continue;
    if (seen === occurrence) return node;
    seen += 1;
  }
  return null;
}

export function suggestionOccurrences(blocks: readonly { id: string; text: string }[]): Map<string, number> {
  const seen = new Map<string, number>();
  const occurrences = new Map<string, number>();
  for (const block of blocks) {
    const prefix = normalizeBlockText(block.text);
    const count = seen.get(prefix) ?? 0;
    occurrences.set(block.id, count);
    seen.set(prefix, count + 1);
  }
  return occurrences;
}

const proposedTextOf = (suggestion: BlockSuggestion): string | null =>
  suggestion.markdown === null || suggestion.markdown.trim() === "" ? null : suggestion.markdown;

export function suggestionOverlay(
  suggestion: BlockSuggestion | null | undefined,
  block: { text: string },
): SuggestionOverlay | null {
  if (suggestion === null || suggestion === undefined) return null;
  const current = block.text.trim() === "" ? null : block.text;
  const proposed = proposedTextOf(suggestion);
  const base = { suggestionId: suggestion.id, op: suggestion.op, placement: suggestion.placement ?? "after" };
  if (suggestion.op === "replace_block") {
    return current === null && proposed === null ? null : { ...base, kind: "replace", current, proposed };
  }
  if (suggestion.op === "delete_block")
    return current === null ? null : { ...base, kind: "delete", current, proposed: null };
  if (suggestion.op === "insert_blocks")
    return proposed === null ? null : { ...base, kind: "insert", current: null, proposed };
  return null;
}
