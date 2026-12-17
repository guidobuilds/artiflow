import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { commentDecorations, type CommentAnchor, type CommentRange } from "@artiflow/domain/comment-anchors";

type Thread = { id: string; quotedText: string; createdAt: string; anchor: CommentAnchor };
export type EditorMarker = CommentRange & Thread;

export function selectionOffset(doc: Node, from: number, to: number): number {
  const start = doc.resolve(from).before(1);
  const throughSelection = doc.textBetween(start, to, "\n").replace(/\s+/g, " ").trimEnd();
  return throughSelection.length - doc.textBetween(from, to, "\n").replace(/\s+/g, " ").trim().length;
}

export function syncMarkers(doc: Node, source: string, threads: Thread[], previous: EditorMarker[]): EditorMarker[] {
  const existing = new Map(previous.map((marker) => [marker.id, marker]));
  const missing = threads.filter((thread) => !existing.has(thread.id));
  if (missing.length) {
    const runs: { text: string; from: number }[] = [];
    doc.descendants((node, from) => {
      if (node.isText) runs.push({ text: node.text!, from });
    });
    const byId = new Map(missing.map((thread) => [thread.id, thread]));
    for (const range of commentDecorations(source, missing, runs)) {
      const first = existing.get(range.id);
      if (first) first.to = range.to;
      else existing.set(range.id, { ...byId.get(range.id)!, ...range });
    }
  }
  return Array.from(existing.values());
}

export function mapMarkers(transaction: Transaction, markers: EditorMarker[]): EditorMarker[] {
  if (!transaction.docChanged) return markers;
  if (transaction.getMeta("preventUpdate")) return [];
  return markers.map((marker) => {
    const collapsed = marker.from === marker.to;
    const from = transaction.mapping.map(marker.from, collapsed ? -1 : 1);
    const to = Math.max(from, transaction.mapping.map(marker.to, collapsed ? 1 : -1));
    const stale = transaction.doc.textBetween(from, to, "\n") !== marker.quotedText;
    return { ...marker, from, to, stale, className: stale ? "comment-marker comment-marker-stale" : "comment-marker" };
  });
}
