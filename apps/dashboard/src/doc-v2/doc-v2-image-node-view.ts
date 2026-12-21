import type { NodeViewRenderer, NodeViewRendererProps } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import {
  clampImageWidth,
  DOC_V2_IMAGE_MAX_WIDTH,
  DOC_V2_IMAGE_MIN_WIDTH,
  safeImageLink,
} from "./doc-v2-image-actions.ts";

export type DocV2ImageNodeOptions = {
  imageSrc?: (sha256: string) => string;
  onResize?: (nodeId: string, width: number) => void;
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const LINK_TARGET_REL = "noopener noreferrer nofollow";

export const docV2ImageNodeView = (options: DocV2ImageNodeOptions): NodeViewRenderer => {
  return ({ node, getPos, editor }: NodeViewRendererProps) => {
    let current = node;
    const figure = document.createElement("figure");
    figure.className = "docv2-image-node";
    figure.contentEditable = "false";
    const frame = document.createElement("div");
    frame.className = "docv2-image-frame";
    const anchor = document.createElement("a");
    anchor.className = "docv2-image-anchor";
    const img = document.createElement("img");
    img.draggable = false;
    const missing = document.createElement("span");
    missing.className = "docv2-image-missing";
    missing.hidden = true;
    const caption = document.createElement("figcaption");
    caption.className = "docv2-image-caption";
    const handle = document.createElement("div");
    handle.className = "docv2-image-resize-handle";
    handle.setAttribute("role", "slider");
    handle.setAttribute("tabindex", "0");
    handle.setAttribute("aria-label", "Resize image");
    handle.setAttribute("aria-valuemin", String(DOC_V2_IMAGE_MIN_WIDTH));
    handle.setAttribute("aria-valuemax", String(DOC_V2_IMAGE_MAX_WIDTH));
    anchor.append(img);
    frame.append(anchor, missing, handle);
    figure.append(frame, caption);

    const nodeIdOf = (target: ProseMirrorNode): string =>
      typeof target.attrs.nodeId === "string" ? target.attrs.nodeId : "";
    const widthOf = (target: ProseMirrorNode): number | null =>
      typeof target.attrs.width === "number" ? target.attrs.width : null;
    const alignmentOf = (target: ProseMirrorNode): "left" | "center" | "right" =>
      target.attrs.alignment === "center" || target.attrs.alignment === "right" ? target.attrs.alignment : "left";
    const effectiveWidth = (target: ProseMirrorNode): number => {
      const width = widthOf(target);
      if (width !== null) return clampImageWidth(width);
      const rendered = frame.getBoundingClientRect().width;
      if (Number.isFinite(rendered) && rendered >= DOC_V2_IMAGE_MIN_WIDTH) return clampImageWidth(rendered);
      if (img.naturalWidth > 0) return clampImageWidth(img.naturalWidth);
      return 640;
    };

    const apply = (target: ProseMirrorNode): void => {
      const attrs = target.attrs as Record<string, unknown>;
      const nodeId = nodeIdOf(target);
      const sha = typeof attrs.sha256 === "string" && HEX_SHA256.test(attrs.sha256) ? attrs.sha256 : "";
      const alt = typeof attrs.alt === "string" ? attrs.alt : "";
      const captionText = typeof attrs.caption === "string" ? attrs.caption : "";
      const width = widthOf(target);
      const alignment = alignmentOf(target);
      const link = safeImageLink(attrs.link);
      figure.dataset.nodeId = nodeId;
      figure.dataset.alignment = alignment;
      figure.dataset.imageState = sha === "" ? "unavailable" : "loading";
      frame.style.width = width === null ? "" : `${width}px`;
      frame.dataset.width = width === null ? "" : String(width);
      img.alt = alt;
      caption.textContent = captionText;
      caption.hidden = captionText === "";
      if (link === null) {
        anchor.removeAttribute("href");
        anchor.removeAttribute("target");
        anchor.removeAttribute("rel");
        anchor.dataset.imageLink = "false";
      } else {
        anchor.href = link;
        anchor.target = "_blank";
        anchor.rel = LINK_TARGET_REL;
        anchor.dataset.imageLink = "true";
      }
      handle.setAttribute("aria-valuenow", String(effectiveWidth(target)));
      handle.hidden = sha === "";
      const src = sha === "" ? "" : (options.imageSrc?.(sha) ?? "");
      if (src === "") {
        img.removeAttribute("src");
        img.hidden = true;
        missing.hidden = false;
        missing.textContent = alt === "" ? "Image unavailable" : `${alt} (unavailable)`;
        figure.dataset.imageState = "unavailable";
        return;
      }
      if (img.getAttribute("src") !== src) {
        img.hidden = false;
        missing.hidden = true;
        img.src = src;
      }
      if (img.complete) {
        if (img.naturalWidth > 0) {
          figure.dataset.imageState = "authorized";
          img.hidden = false;
          missing.hidden = true;
        } else if (img.getAttribute("src") === src) {
          figure.dataset.imageState = "unavailable";
          img.hidden = true;
          missing.hidden = false;
          missing.textContent = alt === "" ? "Image unavailable" : `${alt} (unavailable)`;
        }
      }
    };

    img.addEventListener("load", () => {
      if (img.naturalWidth > 0) {
        figure.dataset.imageState = "authorized";
        img.hidden = false;
        missing.hidden = true;
      }
    });
    img.addEventListener("error", () => {
      figure.dataset.imageState = "unavailable";
      img.hidden = true;
      missing.hidden = false;
      const alt = typeof current.attrs.alt === "string" ? current.attrs.alt : "";
      missing.textContent = alt === "" ? "Image unavailable" : `${alt} (unavailable)`;
    });

    const selectThis = (): void => {
      const position = typeof getPos === "function" ? getPos() : null;
      if (typeof position !== "number") return;
      editor.commands.setNodeSelection(position);
      editor.view.focus();
    };

    frame.addEventListener("click", (event) => {
      const onLinkedAnchor =
        event.target instanceof Node && anchor.contains(event.target) && anchor.hasAttribute("href");
      if (!editor.isEditable && onLinkedAnchor) return;
      event.preventDefault();
      event.stopPropagation();
      selectThis();
    });

    handle.addEventListener("pointerdown", (event) => {
      if (!editor.isEditable) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = effectiveWidth(current);
      let nextWidth = startWidth;
      const move = (moveEvent: PointerEvent): void => {
        nextWidth = clampImageWidth(startWidth + (moveEvent.clientX - startX));
        frame.style.width = `${nextWidth}px`;
        handle.setAttribute("aria-valuenow", String(nextWidth));
      };
      const end = (): void => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        if (nextWidth !== startWidth && typeof current.attrs.nodeId === "string")
          options.onResize?.(current.attrs.nodeId, nextWidth);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });

    handle.addEventListener("keydown", (event) => {
      if (!editor.isEditable) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End")
        return;
      event.preventDefault();
      event.stopPropagation();
      const base = effectiveWidth(current);
      const step = Math.max(16, Math.round(base * 0.1));
      const next =
        event.key === "Home"
          ? DOC_V2_IMAGE_MIN_WIDTH
          : event.key === "End"
            ? DOC_V2_IMAGE_MAX_WIDTH
            : clampImageWidth(event.key === "ArrowLeft" ? base - step : base + step);
      if (typeof current.attrs.nodeId === "string") options.onResize?.(current.attrs.nodeId, next);
    });

    apply(node);
    return {
      dom: figure,
      update(updated) {
        if (updated.type.name !== "image") return false;
        current = updated;
        apply(updated);
        return true;
      },
      selectNode() {
        figure.classList.add("is-selected");
      },
      deselectNode() {
        figure.classList.remove("is-selected");
      },
      stopEvent(event) {
        if (!editor.isEditable) return false;
        if (event.type === "pointerdown" || event.type === "mousedown" || event.type === "click") return true;
        return false;
      },
      ignoreMutation() {
        return true;
      },
    };
  };
};
