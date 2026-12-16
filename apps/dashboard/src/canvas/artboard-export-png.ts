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

export const artboardExportFragmentOf = (html: string): ArtboardExportFragment | null => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  if (parsed.body === null) return null;
  const css = Array.from(parsed.querySelectorAll("style"))
    .map((element: HTMLStyleElement) => element.textContent ?? "")
    .filter((text) => text.trim() !== "")
    .join("\n");
  const holder = parsed.createElement("div");
  for (const child of Array.from(parsed.body.childNodes)) {
    holder.appendChild(parsed.importNode(child, true));
  }
  return { css, body: new XMLSerializer().serializeToString(holder) };
};

const rasterizeOf = async (svg: string, width: number, height: number): Promise<Blob | null> => {
  const image = new Image();
  try {
    const loaded = new Promise<boolean>((resolve) => {
      image.onload = () => resolve(true);
      image.onerror = () => resolve(false);
    });
    image.src = `data:${RASTER_MIME},${encodeURIComponent(svg)}`;
    if (!(await loaded)) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (context === null) return null;
    context.drawImage(image, 0, 0);
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob: Blob | null) => resolve(blob), "image/png"),
    );
  } catch {
    return null;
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
