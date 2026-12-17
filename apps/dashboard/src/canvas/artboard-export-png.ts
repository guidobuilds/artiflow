import type { InteriorBox, InteriorSnapshot } from "@artiflow/domain/interior-protocol";

import {
  ARTBOARD_EXPORT_FAILED,
  artboardExportFilenameOf,
  artboardExportRefusalOf,
  artboardExportRootStyleOf,
  artboardExportSvgOf,
  type ArtboardExportScale,
  type ArtboardExportTarget,
} from "./artboard-export.ts";

const DOWNLOAD_REVOKE_MS = 4_000;
const RASTER_MIME = "image/svg+xml;charset=utf-8";

export type ArtboardExportOutcome =
  | { readonly status: "saved"; readonly filename: string }
  | { readonly status: "blocked"; readonly message: string }
  | { readonly status: "cancelled" };

export type ArtboardExportFragment = {
  readonly css: string;
  readonly body: string;
};

const EVENT_HANDLER_ATTRIBUTE = /^on[a-z]+$/;

type QueryRoot = {
  readonly querySelectorAll?: (selectors: string) => ArrayLike<Element>;
};

const queriedAllOf = (root: Document | Element | null | undefined, selector: string): Element[] => {
  const query = (root as QueryRoot | null | undefined)?.querySelectorAll;
  if (typeof query !== "function") return [];
  return Array.from(query.call(root, selector));
};

const handlersStrippedOf = (element: Element): void => {
  if (typeof element.removeAttribute !== "function") return;
  for (const attribute of Array.from(element.attributes ?? [])) {
    if (EVENT_HANDLER_ATTRIBUTE.test(attribute.name.toLowerCase())) element.removeAttribute(attribute.name);
  }
};

export const artboardExportFragmentOf = (html: string): ArtboardExportFragment | null => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  if (parsed.body === null) return null;
  const css = queriedAllOf(parsed, "style")
    .map((element) => element.textContent ?? "")
    .filter((text) => text.trim() !== "")
    .join("\n");
  const bodyScope = typeof parsed.body.querySelectorAll === "function" ? parsed.body : parsed;
  for (const script of queriedAllOf(bodyScope, "script")) {
    if (typeof script.remove === "function") script.remove();
  }
  for (const element of queriedAllOf(bodyScope, "*")) handlersStrippedOf(element);
  const holder = parsed.createElement("div");
  for (const child of Array.from(parsed.body.childNodes)) {
    holder.appendChild(parsed.importNode(child, true));
  }
  return { css, body: new XMLSerializer().serializeToString(holder) };
};

const loadedImageOf = async (src: string): Promise<HTMLImageElement | null> => {
  const image = new Image();
  const loaded = new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
  });
  image.src = src;
  if (!(await loaded)) return null;
  if (typeof image.decode === "function") {
    try {
      await image.decode();
    } catch {
      return image;
    }
  }
  return image;
};

const drawnBlobOf = async (image: HTMLImageElement, width: number, height: number): Promise<Blob | null> => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  try {
    context.drawImage(image, 0, 0, width, height);
  } catch {
    return null;
  }
  try {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((value: Blob | null) => resolve(value), "image/png"),
    );
    return blob !== null && blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
};

const rasterizeSrcOf = async (src: string, width: number, height: number): Promise<Blob | null> => {
  const image = await loadedImageOf(src);
  if (image === null) return null;
  return drawnBlobOf(image, width, height);
};

const rasterizeOf = async (svg: string, width: number, height: number): Promise<Blob | null> => {
  const dataUrl = `data:${RASTER_MIME},${encodeURIComponent(svg)}`;
  const direct = await rasterizeSrcOf(dataUrl, width, height);
  if (direct !== null) return direct;
  if (typeof URL.createObjectURL !== "function") return null;
  let objectUrl = "";
  try {
    objectUrl = URL.createObjectURL(new Blob([svg], { type: RASTER_MIME }));
    return await rasterizeSrcOf(objectUrl, width, height);
  } catch {
    return null;
  } finally {
    if (objectUrl !== "") URL.revokeObjectURL(objectUrl);
  }
};

const saveOf = (blob: Blob, filename: string): void => {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), DOWNLOAD_REVOKE_MS);
};

export const artboardExportPngOf = async (input: {
  readonly html: string;
  readonly snapshot: InteriorSnapshot | null;
  readonly selection: InteriorBox | null;
  readonly selectionId: string | null;
  readonly target: ArtboardExportTarget;
  readonly scale: ArtboardExportScale;
  readonly title: string;
  readonly frameName: string;
  readonly stillCurrent?: () => boolean;
}): Promise<ArtboardExportOutcome> => {
  const refusal = artboardExportRefusalOf({
    snapshot: input.snapshot,
    selection: input.selection,
    target: input.target,
    scale: input.scale,
    html: input.html,
  });
  if ("message" in refusal) return { status: "blocked", message: refusal.message };
  if (input.snapshot === null) return { status: "blocked", message: ARTBOARD_EXPORT_FAILED };
  const fragment = artboardExportFragmentOf(input.html);
  if (fragment === null) return { status: "blocked", message: ARTBOARD_EXPORT_FAILED };
  if (input.stillCurrent !== undefined && !input.stillCurrent()) return { status: "cancelled" };
  const svg = artboardExportSvgOf({
    region: refusal.region,
    css: fragment.css,
    rootStyle: artboardExportRootStyleOf(input.snapshot.root.styles),
    body: fragment.body,
  });
  const blob = await rasterizeOf(svg, refusal.region.pixelWidth, refusal.region.pixelHeight);
  if (input.stillCurrent !== undefined && !input.stillCurrent()) return { status: "cancelled" };
  if (blob === null) return { status: "blocked", message: ARTBOARD_EXPORT_FAILED };
  const filename = artboardExportFilenameOf({
    title: input.title,
    frameName: input.frameName,
    target: input.target,
    selectionId: input.selectionId,
    scale: input.scale,
  });
  saveOf(blob, filename);
  return { status: "saved", filename };
};
