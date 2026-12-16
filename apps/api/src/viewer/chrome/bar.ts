import type { ViewerChrome } from "../model.ts";
import { escapeAttribute, LOGO_MARK } from "./theme.ts";

export type ArtifactBarIdentity = {
  readonly artifactId: string;
  readonly kind: string;
  readonly title: string;
  readonly revisionNumber: number;
};

export type BarProps = {
  readonly chrome: ViewerChrome;
  readonly control?: string | undefined;
  readonly artifactId?: string | undefined;
  readonly kind?: string | undefined;
  readonly title?: string | undefined;
  readonly revisionNumber?: number | undefined;
};

const controlCell = (control: string | undefined): string =>
  control === undefined ? "" : `<div class="vbar-cell vbar-actions" data-control="actions">${control}</div>\n`;

const DOCUMENT_ICON = "M14 3H5v18h14V8z M14 3v5h5M8 17v-5m0 0-1.8 1.8M8 12l1.8 1.8M16 12v5m0 0 1.8-1.8M16 17l-1.8-1.8";
const DESIGN_ICON = "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4 M8 8h8v8h-8z";
const PRESENTATION_ICON = "M3 8h18v12h-18z M6 4h12";
const PAGE_ICON = "M14 3H5v18h14V8z M14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2";

const embedKindIcon = (kind: string | undefined): string => {
  if (kind === "canvas") return DESIGN_ICON;
  if (kind === "deck") return PRESENTATION_ICON;
  if (kind === "html") return PAGE_ICON;
  return DOCUMENT_ICON;
};

const EYE_PATH =
  "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z M9.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z";

const EXT_PATH = "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6";

const icon = (path: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"></path></svg>`;

const embedBar = (props: BarProps): string => {
  const id = encodeURIComponent(props.artifactId ?? "");
  const title = escapeAttribute(props.title ?? "");
  const version = props.revisionNumber === undefined ? "" : `v${props.revisionNumber}`;
  const kindPath = embedKindIcon(props.kind);
  return `<header class="vembed-bar">
<div class="vembed-grp vembed-left"><span class="vembed-logo">artiflow</span><span class="vembed-title">${icon(kindPath)}<span class="vembed-title-text">${title}</span></span><span class="vembed-status">${icon(EYE_PATH)}<span class="vembed-status-text">You can view</span></span><span class="vembed-version">${escapeAttribute(version)}</span></div>
<div class="vembed-grp vembed-right"><a class="vembed-open" href="/artifact/${id}" title="Open in Artiflow">${icon(EXT_PATH)}<span>Open in Artiflow</span></a></div>
</header>`;
};

export const artifactBar = (props: BarProps): string => {
  if (props.chrome === "none") return "";
  if (props.chrome === "embed") return embedBar(props);
  return `<header class="vbar">
<div class="vbar-cell vbar-brand">${LOGO_MARK}<span>artiflow</span></div>
${controlCell(props.control)}</header>`;
};
