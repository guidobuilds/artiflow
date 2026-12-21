export const DOC_CALLOUT_KINDS = ["info", "warning", "error", "success", "note", "custom"] as const;
export type DocCalloutKind = (typeof DOC_CALLOUT_KINDS)[number];

export const DOC_CALLOUT_LABELS: Readonly<Record<DocCalloutKind, string>> = {
  info: "Information",
  warning: "Warning",
  error: "Error",
  success: "Success",
  note: "Note",
  custom: "Callout",
};

export const DOC_RICH_MARK_TYPES = ["underline", "highlight", "subscript", "superscript"] as const;

export const DOC_MENTION_USER_ID_PATTERN = /^[A-Za-z0-9._:@+-]{1,256}$/;
export const DOC_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isDocCalendarDate = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = DOC_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export const docDateLabel = (start: string, end: string | null): string =>
  end === null || end === start ? start : `${start} – ${end}`;

export const isDocCalloutKind = (value: unknown): value is DocCalloutKind =>
  typeof value === "string" && (DOC_CALLOUT_KINDS as readonly string[]).includes(value);

export type DocRichMarker =
  | { kind: "callout"; calloutKind: DocCalloutKind; title: string | null }
  | { kind: "toggle"; open: boolean; title: string };

const markerCalloutKind: Readonly<Record<string, DocCalloutKind>> = {
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
  SUCCESS: "success",
  NOTE: "note",
  CUSTOM: "custom",
};

const hasLineTerminator = (text: string): boolean => {
  for (const char of text) {
    if (char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029") return true;
  }
  return false;
};

const markerTitle = (remainder: string): string | null => {
  if (remainder.length === 0) return "";
  const first = remainder[0];
  if (first !== " " && first !== "\t") return null;
  if (hasLineTerminator(remainder)) return null;
  return remainder.trim();
};

export function parseDocRichMarker(line: string): DocRichMarker | null {
  if (line.startsWith("[!TOGGLE")) {
    const sign = line[8];
    if ((sign === "+" || sign === "-") && line[9] === "]") {
      const title = markerTitle(line.slice(10));
      if (title !== null) return { kind: "toggle", open: sign === "+", title: title === "" ? "Toggle" : title };
    }
  }
  if (!line.startsWith("[!")) return null;
  const close = line.indexOf("]", 2);
  if (close <= 2) return null;
  const key = line.slice(2, close);
  if (!Object.hasOwn(markerCalloutKind, key)) return null;
  const kind = markerCalloutKind[key];
  if (kind === undefined) return null;
  const title = markerTitle(line.slice(close + 1));
  if (title === null) return null;
  return { kind: "callout", calloutKind: kind, title: title === "" ? null : title };
}

export function docRichMarkerLine(marker: DocRichMarker): string {
  if (marker.kind === "toggle") {
    const base = `[!TOGGLE${marker.open ? "+" : "-"}]`;
    return marker.title.trim() === "" ? base : `${base} ${marker.title}`;
  }
  const base = `[!${marker.calloutKind.toUpperCase()}]`;
  return marker.title === null || marker.title.trim() === "" ? base : `${base} ${marker.title}`;
}
