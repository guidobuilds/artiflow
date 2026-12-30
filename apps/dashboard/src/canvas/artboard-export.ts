import type { InteriorBox, InteriorSnapshot } from "@artiflow/domain/interior-protocol";

export const ARTBOARD_EXPORT_TITLE = "Export";
export const ARTBOARD_EXPORT_SCALES = [1, 2] as const;
export const ARTBOARD_EXPORT_MAX_PIXELS = 4096;
export const ARTBOARD_EXPORT_UNAVAILABLE = "Select an element inside the artboard to export it.";
export const ARTBOARD_EXPORT_BLOCKED = "This artboard loads remote resources, so the canvas cannot capture a PNG.";
export const ARTBOARD_EXPORT_EMPTY = "That selection has no area inside the artboard to export.";
export const ARTBOARD_EXPORT_FAILED = "The PNG could not be captured from this artboard.";
export const ARTBOARD_EXPORT_PENDING = "Capturing the PNG…";
export const ARTBOARD_EXPORT_WHOLE = "Export whole artboard";
export const ARTBOARD_EXPORT_SELECTION = "Export selection";

const ROOT_STYLE_PROPERTIES = [
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "color",
  "background-color",
  "text-align",
] as const;

const REMOTE_REFERENCE =
  /(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s)>]+)|url\(\s*["']?((?:https?:)?\/\/[^"'\s)]+)/i;

export type ArtboardExportTarget = "selection" | "artboard";
export type ArtboardExportScale = (typeof ARTBOARD_EXPORT_SCALES)[number];
export type ArtboardExportRequest = {
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
};

export type ArtboardExportDocument = {
  readonly width: number;
  readonly height: number;
};

export type ArtboardExportRegion = {
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly document: ArtboardExportDocument;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
};

const finiteBox = (box: InteriorBox): boolean =>
  [box.x, box.y, box.width, box.height].every((value) => Number.isFinite(value));

const documentOfBox = (box: InteriorBox): ArtboardExportDocument | null => {
  if (!finiteBox(box)) return null;
  const width = Math.round(box.width);
  const height = Math.round(box.height);
  if (width < 1 || height < 1) return null;
  if (width > ARTBOARD_EXPORT_MAX_PIXELS || height > ARTBOARD_EXPORT_MAX_PIXELS) return null;
  return { width, height };
};

export const artboardExportDocumentOf = (snapshot: InteriorSnapshot | null): ArtboardExportDocument | null =>
  snapshot === null ? null : documentOfBox(snapshot.root.box);

export const artboardExportRegionOf = (input: {
  readonly document: ArtboardExportDocument;
  readonly selection: InteriorBox | null;
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
}): ArtboardExportRegion | null => {
  const { document, scale } = input;
  const source =
    input.target === "artboard"
      ? { x: 0, y: 0, width: document.width, height: document.height }
      : input.selection === null || !finiteBox(input.selection)
        ? null
        : input.selection;
  if (source === null) return null;
  if (!(source.width > 0) || !(source.height > 0)) return null;
  const left = Math.max(0, Math.round(source.x));
  const top = Math.max(0, Math.round(source.y));
  const right = Math.min(document.width, Math.round(source.x + source.width));
  const bottom = Math.min(document.height, Math.round(source.y + source.height));
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (pixelWidth > ARTBOARD_EXPORT_MAX_PIXELS || pixelHeight > ARTBOARD_EXPORT_MAX_PIXELS) return null;
  return {
    target: input.target,
    scale,
    x: left,
    y: top,
    width,
    height,
    document,
    pixelWidth,
    pixelHeight,
  };
};

export const artboardExportRootStyleOf = (styles: Readonly<Record<string, string>>): string => {
  const picked = ROOT_STYLE_PROPERTIES.flatMap((property) => {
    const value = styles[property];
    return value === undefined || value.trim() === "" ? [] : [`${property}:${value.trim()}`];
  });
  const background = styles["background-color"] === undefined ? ["background:#ffffff"] : [];
  return ["margin:0", ...background, ...picked].join(";");
};

const xmlTextOf = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("]]>", "]]&gt;");

const xmlAttributeOf = (value: string): string => xmlTextOf(value).replaceAll('"', "&quot;");

export const artboardExportSvgOf = (input: {
  readonly region: ArtboardExportRegion;
  readonly css: string;
  readonly rootStyle: string;
  readonly body: string;
}): string => {
  const { region } = input;
  const size = `width:${region.document.width}px;height:${region.document.height}px;${input.rootStyle}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${region.pixelWidth}" height="${region.pixelHeight}" viewBox="${region.x} ${region.y} ${region.width} ${region.height}">`,
    `<foreignObject x="0" y="0" width="${region.document.width}" height="${region.document.height}">`,
    `<div xmlns="http://www.w3.org/1999/xhtml" style="${xmlAttributeOf(size)}">`,
    `<style>${xmlTextOf(input.css)}</style>`,
    input.body,
    `</div></foreignObject></svg>`,
  ].join("");
};

export const artboardExportRemoteOf = (html: string): string | null => {
  const match = REMOTE_REFERENCE.exec(html);
  if (match === null) return null;
  return match[1] ?? match[2] ?? null;
};

export type ArtboardExportRefusal = { readonly region: ArtboardExportRegion } | { readonly message: string };

export const artboardExportRefusalOf = (input: {
  readonly snapshot: InteriorSnapshot | null;
  readonly selection: InteriorBox | null;
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
  readonly html: string;
}): ArtboardExportRefusal => {
  const size = artboardExportDocumentOf(input.snapshot);
  if (size === null) return { message: ARTBOARD_EXPORT_UNAVAILABLE };
  const region = artboardExportRegionOf({
    document: size,
    selection: input.selection,
    target: input.target,
    scale: input.scale,
  });
  if (region === null) return { message: ARTBOARD_EXPORT_EMPTY };
  const remote = artboardExportRemoteOf(input.html);
  if (remote !== null) return { message: `${ARTBOARD_EXPORT_BLOCKED} (${remote})` };
  return { region };
};

const slugOf = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

export const artboardExportFilenameOf = (input: {
  readonly title: string;
  readonly frameName: string;
  readonly target: ArtboardExportTarget;
  readonly selectionId: string | null;
  readonly scale: ArtboardExportScale;
}): string => {
  const base = slugOf(input.title) || slugOf(input.frameName) || "artboard";
  const element = input.target === "selection" && input.selectionId !== null ? slugOf(input.selectionId) : "";
  const stem = element === "" ? base : `${base}-${element}`;
  return `${stem}${input.scale === 2 ? "-2x" : ""}.png`;
};
