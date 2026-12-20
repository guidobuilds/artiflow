export const DOC_V2_CALLOUT_KINDS = ["info", "warning", "error", "success", "note", "custom"] as const;
export type DocV2CalloutKind = (typeof DOC_V2_CALLOUT_KINDS)[number];

export const DOC_V2_CALLOUT_LABELS: Readonly<Record<DocV2CalloutKind, string>> = {
  info: "Information",
  warning: "Warning",
  error: "Error",
  success: "Success",
  note: "Note",
  custom: "Callout",
};

export const DOC_V2_RICH_MARK_TYPES = ["underline", "highlight", "subscript", "superscript"] as const;

export const DOC_V2_MENTION_USER_ID_PATTERN = /^[A-Za-z0-9._:@+-]{1,256}$/;
export const DOC_V2_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isDocV2CalendarDate = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = DOC_V2_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

export const docV2DateLabel = (start: string, end: string | null): string =>
  end === null || end === start ? start : `${start} – ${end}`;

export const isDocV2CalloutKind = (value: unknown): value is DocV2CalloutKind =>
  typeof value === "string" && (DOC_V2_CALLOUT_KINDS as readonly string[]).includes(value);

export type DocV2RichMarker =
  | { kind: "callout"; calloutKind: DocV2CalloutKind; title: string | null }
  | { kind: "toggle"; open: boolean; title: string };

const CALLOUT_MARKER = /^\[!(INFO|WARNING|ERROR|SUCCESS|NOTE|CUSTOM)\](?:[ \t]+(.*))?$/;
const TOGGLE_MARKER = /^\[!TOGGLE([+-])\](?:[ \t]+(.*))?$/;

const markerCalloutKind: Readonly<Record<string, DocV2CalloutKind>> = {
  INFO: "info",
  WARNING: "warning",
  ERROR: "error",
  SUCCESS: "success",
  NOTE: "note",
  CUSTOM: "custom",
};

export function parseDocV2RichMarker(line: string): DocV2RichMarker | null {
  const toggle = TOGGLE_MARKER.exec(line);
  if (toggle !== null) {
    const title = (toggle[2] ?? "").trim();
    return { kind: "toggle", open: toggle[1] === "+", title: title === "" ? "Toggle" : title };
  }
  const callout = CALLOUT_MARKER.exec(line);
  if (callout !== null) {
    const key = (callout[1] ?? "").toUpperCase();
    const kind = markerCalloutKind[key];
    if (kind === undefined) return null;
    const title = (callout[2] ?? "").trim();
    return { kind: "callout", calloutKind: kind, title: title === "" ? null : title };
  }
  return null;
}

export function docV2RichMarkerLine(marker: DocV2RichMarker): string {
  if (marker.kind === "toggle") {
    const base = `[!TOGGLE${marker.open ? "+" : "-"}]`;
    return marker.title.trim() === "" ? base : `${base} ${marker.title}`;
  }
  const base = `[!${marker.calloutKind.toUpperCase()}]`;
  return marker.title === null || marker.title.trim() === "" ? base : `${base} ${marker.title}`;
}
