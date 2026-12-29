export const DOC_CURRENT_VERSION = "current";

export type DocPinOption = { value: string; label: string; short: string };

export type DocPinHistoryEntry =
  | { type: "version"; versionId: string; kind: "automatic" | "named"; name: string | null; createdAt: string }
  | { type: "protection" };

export const docPinOptionsOf = (
  entries: readonly DocPinHistoryEntry[],
  dayOf: (iso: string) => string,
): DocPinOption[] => {
  const named: DocPinOption[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "version" || entry.kind !== "named" || entry.name === null) continue;
    if (seen.has(entry.versionId)) continue;
    seen.add(entry.versionId);
    named.push({
      value: entry.versionId,
      label: `Named version: ${entry.name} · ${dayOf(entry.createdAt)}`,
      short: `version “${entry.name}”`,
    });
  }
  return [
    { value: DOC_CURRENT_VERSION, label: "Current version · latest saved content", short: "the current version" },
    ...named,
  ];
};
