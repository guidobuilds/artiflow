export const DOC_V2_CURRENT_VERSION = "current";

export type DocV2PinOption = { value: string; label: string };

export type DocV2PinHistoryEntry =
  | { type: "version"; versionId: string; kind: "automatic" | "named"; name: string | null; createdAt: string }
  | { type: "protection" };

export const docV2PinOptionsOf = (
  entries: readonly DocV2PinHistoryEntry[],
  dayOf: (iso: string) => string,
): DocV2PinOption[] => {
  const named: DocV2PinOption[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "version" || entry.kind !== "named" || entry.name === null) continue;
    if (seen.has(entry.versionId)) continue;
    seen.add(entry.versionId);
    named.push({
      value: entry.versionId,
      label: `Named version: ${entry.name} · ${dayOf(entry.createdAt)}`,
    });
  }
  return [{ value: DOC_V2_CURRENT_VERSION, label: "Current version · latest saved content" }, ...named];
};
