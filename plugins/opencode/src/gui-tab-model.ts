import type { Association } from "@artiflow/plugin-core/association-list";

type IconName = "globe" | "file-document" | "dot-grid" | "expand" | "stop";

const KIND_ICONS = new Map<string, IconName>([
  ["html", "globe"],
  ["doc", "file-document"],
  ["canvas", "dot-grid"],
  ["deck", "expand"],
]);

export const artifactIcon = (kind?: string): IconName =>
  (kind === undefined ? undefined : KIND_ICONS.get(kind)) ?? "stop";

export function recentWrite(row: Association, openedAt?: string, now = Date.now()): boolean {
  const age = now - Date.parse(row.at);
  return openedAt !== row.at && age >= 0 && age < 180_000;
}
