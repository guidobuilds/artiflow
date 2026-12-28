import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import { clampImageWidth, DOC_IMAGE_MAX_WIDTH, DOC_IMAGE_MIN_WIDTH } from "./doc-image-actions.ts";
import {
  intersectDocImageRects,
  placeDocImageBar,
  placeDocImageDetails,
  type DocImagePlacementMode,
  type DocImageRect,
  type DocImageSize,
} from "./doc-image-bar-layout.ts";
import { useNarrowViewport } from "./doc-viewport-hooks.ts";

export type DocImageBarImage = {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
  width: number | null;
  alignment: "left" | "center" | "right" | null;
  link: string | null;
};

export type DocImageBarProps = {
  image: DocImageBarImage;
  scrollerRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  layoutSignal: unknown;
  zoom: number;
  touch: boolean;
  disabledReason?: string;
  commentDisabledReason?: string;
  onApply: (details: { alt: string; caption: string | null; link: string | null }) => string | null;
  onWidth: (width: number | null) => void;
  onAlign?: (alignment: "left" | "center" | "right") => void;
  onReplace: () => void;
  onComment: () => void;
  onRemove: () => void;
  onOpen: () => void;
  onCopyLink: () => void;
  onDownload: () => void;
  focusDocument: () => void;
};

type BarLayoutState = {
  ready: boolean;
  hidden: boolean;
  mode: DocImagePlacementMode;
  styleLeft: number;
  styleTop: number;
  viewportLeft: number;
  viewportTop: number;
  barWidth: number;
  barHeight: number;
  scroller: DocImageRect;
  frame: DocImageRect;
  figure: DocImageRect;
};

const EMPTY_RECT: DocImageRect = { left: 0, top: 0, right: 0, bottom: 0 };

const rectOf = (measured: DOMRect): DocImageRect => ({
  left: measured.left,
  top: measured.top,
  right: measured.right,
  bottom: measured.bottom,
});

const initialLayout: BarLayoutState = {
  ready: false,
  hidden: true,
  mode: "above",
  styleLeft: 0,
  styleTop: 0,
  viewportLeft: 0,
  viewportTop: 0,
  barWidth: 0,
  barHeight: 0,
  scroller: EMPTY_RECT,
  frame: EMPTY_RECT,
  figure: EMPTY_RECT,
};

const asDomRect = (rect: DocImageRect): DOMRect =>
  ({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.right - rect.left,
    height: rect.bottom - rect.top,
    toJSON: () => ({}),
  }) as DOMRect;

export function DocImageBar({
  image,
  scrollerRef,
  stageRef,
  layoutSignal,
  zoom,
  touch,
  disabledReason,
  commentDisabledReason,
  onApply,
  onWidth,
  onAlign,
  onReplace,
  onComment,
  onRemove,
  onOpen,
  onCopyLink,
  onDownload,
  focusDocument,
}: DocImageBarProps) {
  const idPrefix = useId();
  const narrow = useNarrowViewport("(max-width: 680px)");
  const barRef = useRef<HTMLDivElement | null>(null);
  const detailsButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const alignButtonRef = useRef<HTMLButtonElement | null>(null);
  const frameRequestRef = useRef<number | null>(null);
  const barSizeRef = useRef<DocImageSize>({ width: 344, height: touch ? 52 : 40 });
  const [layout, setLayout] = useState<BarLayoutState>(initialLayout);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [alignmentOpen, setAlignmentOpen] = useState(false);
  const locked = disabledReason !== undefined;
  const [alt, setAlt] = useState(image.alt);
  const [caption, setCaption] = useState(image.caption ?? "");
  const [link, setLink] = useState(image.link ?? "");
  const [width, setWidth] = useState(image.width === null ? "" : String(image.width));
  const [error, setError] = useState("");
  const altInputRef = useRef<HTMLInputElement | null>(null);
  const detailsContentRef = useRef<HTMLDivElement | null>(null);
  const detailsObserverRef = useRef<ResizeObserver | null>(null);
  const dirtyRef = useRef({ alt: false, caption: false, link: false, width: false });
  const [detailsSize, setDetailsSize] = useState<DocImageSize>(() => ({
    width: typeof window === "undefined" ? 320 : Math.min(320, window.innerWidth - 16),
    height: 0,
  }));
  const identityRef = useRef(`${image.nodeId}:${image.sha256}`);

  useEffect(() => {
    const identity = `${image.nodeId}:${image.sha256}`;
    if (identityRef.current !== identity) {
      identityRef.current = identity;
      dirtyRef.current = { alt: false, caption: false, link: false, width: false };
      setAlt(image.alt);
      setCaption(image.caption ?? "");
      setLink(image.link ?? "");
      setWidth(image.width === null ? "" : String(image.width));
      setError("");
      return;
    }
    const dirty = dirtyRef.current;
    if (!dirty.alt) setAlt((current) => (current === image.alt ? current : image.alt));
    if (!dirty.caption) {
      const next = image.caption ?? "";
      setCaption((current) => (current === next ? current : next));
    }
    if (!dirty.link) {
      const next = image.link ?? "";
      setLink((current) => (current === next ? current : next));
    }
    if (!dirty.width) {
      const next = image.width === null ? "" : String(image.width);
      setWidth((current) => (current === next ? current : next));
    }
  }, [image.nodeId, image.sha256, image.alt, image.caption, image.link, image.width]);

  useEffect(() => {
    if (!narrow) setAlignmentOpen(false);
  }, [narrow]);

  const setDetailsContentRef = useCallback((node: HTMLDivElement | null) => {
    detailsContentRef.current = node;
    detailsObserverRef.current?.disconnect();
    detailsObserverRef.current = null;
    if (node === null) return;
    const measure = () => {
      const parent = node.parentElement;
      if (parent === null) return;
      const rect = node.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      const style = window.getComputedStyle(parent);
      const extraY = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce(
        (total, value) => total + (Number.parseFloat(value) || 0),
        0,
      );
      const nextWidth = Math.round(parentRect.width * 100) / 100;
      const nextHeight = Math.round((rect.height + extraY) * 100) / 100;
      if (nextWidth <= 0 || nextHeight <= 0) return;
      setDetailsSize((current) =>
        Math.abs(current.width - nextWidth) < 0.5 && Math.abs(current.height - nextHeight) < 0.5
          ? current
          : { width: nextWidth, height: nextHeight },
      );
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      detailsObserverRef.current = observer;
    }
  }, []);

  const computeLayout = useCallback(() => {
    const scroller = scrollerRef.current;
    const stage = stageRef.current;
    const barElement = barRef.current;
    if (scroller === null || stage === null || barElement === null) return;
    const figureElement = stage.querySelector<HTMLElement>(`figure.doc-image-node[data-node-id="${image.nodeId}"]`);
    const frameElement = figureElement?.querySelector<HTMLElement>(".doc-image-frame") ?? null;
    if (figureElement === null || frameElement === null) return;
    const viewport = window.visualViewport;
    const viewportBox: DocImageRect =
      viewport === null || viewport === undefined
        ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
        : {
            left: viewport.offsetLeft,
            top: viewport.offsetTop,
            right: viewport.offsetLeft + viewport.width,
            bottom: viewport.offsetTop + viewport.height,
          };
    const scrollerBox = intersectDocImageRects(rectOf(scroller.getBoundingClientRect()), viewportBox);
    const stageBox = rectOf(stage.getBoundingClientRect());
    const frameBox = rectOf(frameElement.getBoundingClientRect());
    const figureBox = rectOf(figureElement.getBoundingClientRect());
    const barBox = rectOf(barElement.getBoundingClientRect());
    const barWidth = barBox.right - barBox.left || barSizeRef.current.width;
    const barHeight = barBox.bottom - barBox.top || barSizeRef.current.height;
    barSizeRef.current = { width: barWidth, height: barHeight };
    const keepVisible =
      detailsOpen || moreOpen || (narrow && alignmentOpen) || barElement.contains(document.activeElement);
    const placed = placeDocImageBar({
      scroller: scrollerBox,
      frame: frameBox,
      figure: figureBox,
      bar: { width: barWidth, height: barHeight },
      keepVisible,
    });
    setLayout({
      ready: true,
      hidden: placed.hidden,
      mode: placed.mode,
      styleLeft: placed.left - stageBox.left,
      styleTop: placed.top - stageBox.top,
      viewportLeft: placed.left,
      viewportTop: placed.top,
      barWidth,
      barHeight,
      scroller: scrollerBox,
      frame: frameBox,
      figure: figureBox,
    });
  }, [alignmentOpen, detailsOpen, image.nodeId, moreOpen, narrow, scrollerRef, stageRef]);

  const scheduleLayout = useCallback(() => {
    if (frameRequestRef.current !== null) return;
    frameRequestRef.current = window.requestAnimationFrame(() => {
      frameRequestRef.current = null;
      computeLayout();
    });
  }, [computeLayout]);

  useEffect(() => {
    scheduleLayout();
  }, [layoutSignal, narrow, scheduleLayout, touch, zoom]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const stage = stageRef.current;
    if (scroller === null || stage === null) return;
    const figureElement = stage.querySelector<HTMLElement>(`figure.doc-image-node[data-node-id="${image.nodeId}"]`);
    const frameElement = figureElement?.querySelector<HTMLElement>(".doc-image-frame") ?? null;
    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(scroller);
    observer.observe(stage);
    if (figureElement !== null) observer.observe(figureElement);
    if (frameElement !== null) observer.observe(frameElement);
    scroller.addEventListener("scroll", scheduleLayout, { passive: true });
    window.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("resize", scheduleLayout);
    window.visualViewport?.addEventListener("scroll", scheduleLayout);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", scheduleLayout);
      window.removeEventListener("resize", scheduleLayout);
      window.visualViewport?.removeEventListener("resize", scheduleLayout);
      window.visualViewport?.removeEventListener("scroll", scheduleLayout);
    };
  }, [image.nodeId, layoutSignal, scheduleLayout, scrollerRef, stageRef]);

  useEffect(
    () => () => {
      if (frameRequestRef.current !== null) {
        window.cancelAnimationFrame(frameRequestRef.current);
        frameRequestRef.current = null;
      }
      detailsObserverRef.current?.disconnect();
      detailsObserverRef.current = null;
    },
    [],
  );

  const detailsPlacement = useMemo(() => {
    if (!detailsOpen || !layout.ready) return null;
    return placeDocImageDetails({
      scroller: layout.scroller,
      frame: layout.frame,
      figure: layout.figure,
      bar: { mode: layout.mode, top: layout.viewportTop, height: layout.barHeight },
      panel: detailsSize,
    });
  }, [detailsOpen, detailsSize, layout]);

  const detailsOffsets = useMemo(() => {
    if (detailsPlacement === null) return { sideOffset: 12, alignOffset: 0 };
    const frame = layout.frame;
    if (detailsPlacement.side === "right") {
      return { sideOffset: 12, alignOffset: detailsPlacement.top - frame.top };
    }
    if (detailsPlacement.side === "bottom") {
      return {
        sideOffset: detailsPlacement.top - frame.bottom,
        alignOffset: detailsPlacement.left - frame.left,
      };
    }
    const renderedHeight =
      detailsPlacement.maxHeight === null
        ? detailsSize.height
        : Math.min(detailsSize.height, detailsPlacement.maxHeight);
    return {
      sideOffset: frame.top - (detailsPlacement.top + renderedHeight),
      alignOffset: detailsPlacement.left - frame.left,
    };
  }, [detailsPlacement, detailsSize.height, layout.frame]);

  const detailsAnchor = useMemo(() => ({ getBoundingClientRect: () => asDomRect(layout.frame) }), [layout.frame]);
  const detailsAnchorRef = useRef<{ getBoundingClientRect(): DOMRect } | null>(null);
  detailsAnchorRef.current = detailsAnchor;

  const aligned = (alignment: "left" | "center" | "right"): boolean =>
    alignment === "left" ? image.alignment === null || image.alignment === "left" : image.alignment === alignment;
  const currentAlignment: "left" | "center" | "right" =
    image.alignment === "center" || image.alignment === "right" ? image.alignment : "left";
  const alignIcon =
    currentAlignment === "center" ? "align-center" : currentAlignment === "right" ? "align-right" : "align-left";
  const buttonSize = touch ? "touch" : "sm";
  const alignDisabledReason = disabledReason ?? (onAlign === undefined ? "Image alignment is unavailable" : undefined);

  const applyDetails = (): void => {
    if (locked) return;
    const result = onApply({
      alt: alt.trim(),
      caption: caption.trim() === "" ? null : caption.trim(),
      link: link.trim() === "" ? null : link,
    });
    if (result === null) {
      dirtyRef.current.alt = false;
      dirtyRef.current.caption = false;
      dirtyRef.current.link = false;
      setError("");
      return;
    }
    setError("The image details could not be saved.");
  };

  const applyWidth = (): void => {
    if (locked) return;
    const raw = width.trim();
    if (raw === "") {
      setWidth("");
      dirtyRef.current.width = false;
      onWidth(null);
      setError("");
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setError("Width must be a number between 32 and 8192 pixels.");
      return;
    }
    const clamped = clampImageWidth(parsed);
    setWidth(String(clamped));
    dirtyRef.current.width = false;
    onWidth(clamped);
    setError("");
  };

  const detailsContent =
    detailsPlacement === null ? null : (
      <div ref={setDetailsContentRef} className="doc-image-details-body" data-touch={touch ? "true" : undefined}>
        {locked ? <p className="doc-image-details-reason">{disabledReason}</p> : null}
        <label className="doc-image-details-field" htmlFor={`${idPrefix}-alt`}>
          <span>Alt text</span>
          <input
            ref={altInputRef}
            id={`${idPrefix}-alt`}
            aria-label="Image alt text"
            type="text"
            placeholder="Describe the image"
            value={alt}
            disabled={locked}
            aria-disabled={locked || undefined}
            onChange={(event) => {
              dirtyRef.current.alt = true;
              setAlt(event.target.value);
            }}
          />
        </label>
        <label className="doc-image-details-field" htmlFor={`${idPrefix}-caption`}>
          <span>Caption</span>
          <input
            id={`${idPrefix}-caption`}
            aria-label="Image caption"
            type="text"
            value={caption}
            disabled={locked}
            aria-disabled={locked || undefined}
            onChange={(event) => {
              dirtyRef.current.caption = true;
              setCaption(event.target.value);
            }}
          />
        </label>
        <label className="doc-image-details-field" htmlFor={`${idPrefix}-link`}>
          <span>Image link</span>
          <input
            id={`${idPrefix}-link`}
            aria-label="Image link"
            type="text"
            placeholder="https://example.com"
            value={link}
            disabled={locked}
            aria-disabled={locked || undefined}
            onChange={(event) => {
              dirtyRef.current.link = true;
              setLink(event.target.value);
            }}
          />
        </label>
        {error === "" ? null : (
          <p role="alert" className="doc-image-details-error">
            {error}
          </p>
        )}
        <button type="button" className="doc-image-details-primary" disabled={locked} onClick={applyDetails}>
          Apply image details
        </button>
        <div aria-hidden="true" className="doc-image-details-divider" />
        <div className="doc-image-details-width-row">
          <label className="doc-image-details-field doc-image-details-width" htmlFor={`${idPrefix}-width`}>
            <span>Width (px)</span>
            <input
              id={`${idPrefix}-width`}
              aria-label="Image width"
              type="number"
              min={DOC_IMAGE_MIN_WIDTH}
              max={DOC_IMAGE_MAX_WIDTH}
              placeholder="Auto"
              value={width}
              disabled={locked}
              aria-disabled={locked || undefined}
              onChange={(event) => {
                dirtyRef.current.width = true;
                setWidth(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyWidth();
                }
              }}
            />
          </label>
          <button type="button" className="doc-image-details-secondary" disabled={locked} onClick={applyWidth}>
            Apply width
          </button>
        </div>
      </div>
    );

  const barStyle = {
    left: `${layout.styleLeft}px`,
    top: `${layout.styleTop}px`,
    visibility: layout.ready && !layout.hidden ? ("visible" as const) : ("hidden" as const),
  };

  return (
    <Toolbar
      ref={barRef}
      label="Image settings"
      floating
      className="doc-image-bar"
      style={barStyle}
      onFocus={scheduleLayout}
      onBlur={scheduleLayout}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setDetailsOpen(false);
        setMoreOpen(false);
        focusDocument();
      }}
    >
      {narrow ? (
        <DropdownMenu
          label="Image alignment"
          side="top"
          align="start"
          returnFocus={alignButtonRef}
          touch={touch}
          open={alignmentOpen}
          onOpenChange={setAlignmentOpen}
          trigger={
            <ToolbarButton
              ref={alignButtonRef}
              label={`Image alignment: ${currentAlignment}`}
              icon={alignIcon}
              chevron
              size={buttonSize}
              disabledReason={alignDisabledReason}
            />
          }
        >
          <DropdownMenuRadioGroup value={currentAlignment}>
            {(["left", "center", "right"] as const).map((alignment) => (
              <DropdownMenuRadioItem
                key={alignment}
                value={alignment}
                icon={alignment === "left" ? "align-left" : alignment === "center" ? "align-center" : "align-right"}
                disabledReason={alignDisabledReason}
                onSelect={() => {
                  if (alignDisabledReason === undefined) onAlign?.(alignment);
                }}
              >
                {`Align image ${alignment}`}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenu>
      ) : (
        (["left", "center", "right"] as const).map((alignment) => (
          <ToolbarButton
            key={alignment}
            label={`Align image ${alignment}`}
            icon={alignment === "left" ? "align-left" : alignment === "center" ? "align-center" : "align-right"}
            pressed={aligned(alignment)}
            size={buttonSize}
            disabledReason={alignDisabledReason}
            onClick={() => onAlign?.(alignment)}
          />
        ))
      )}
      <ToolbarSeparator />
      <Popover
        label="Image details"
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        side={detailsPlacement?.side ?? "right"}
        align="start"
        sideOffset={detailsOffsets.sideOffset}
        alignOffset={detailsOffsets.alignOffset}
        avoidCollisions={false}
        anchorRef={detailsAnchorRef}
        returnFocus={detailsButtonRef}
        className="doc-image-details w-[min(320px,calc(100vw-16px))] p-2.5"
        style={
          detailsSize.height === 0
            ? { visibility: "hidden" }
            : detailsPlacement?.maxHeight === null || detailsPlacement === null
              ? undefined
              : { maxHeight: `${detailsPlacement.maxHeight}px`, overflowY: "auto" }
        }
        onOpenAutoFocus={(event) => {
          if (!locked && altInputRef.current !== null) {
            event.preventDefault();
            altInputRef.current.focus({ preventScroll: true });
          }
        }}
        trigger={
          <ToolbarButton
            ref={detailsButtonRef}
            label="Image details"
            icon="sliders"
            text={narrow ? undefined : "Details"}
            size={buttonSize}
            className={touch ? "px-1.5" : undefined}
          />
        }
      >
        {detailsContent}
      </Popover>
      <ToolbarButton
        label="Replace image"
        icon="refresh"
        size={buttonSize}
        disabledReason={disabledReason}
        onClick={onReplace}
      />
      <ToolbarButton
        label="Comment on image"
        icon="chat"
        size={buttonSize}
        disabledReason={commentDisabledReason}
        onClick={onComment}
      />
      <ToolbarButton
        label="Remove image"
        icon="trash"
        tone="danger"
        size={buttonSize}
        disabledReason={disabledReason}
        onClick={onRemove}
      />
      <ToolbarSeparator />
      <DropdownMenu
        label="More image actions"
        side={layout.mode === "above" ? "top" : "bottom"}
        align="start"
        touch={touch}
        returnFocus={moreButtonRef}
        open={moreOpen}
        onOpenChange={setMoreOpen}
        trigger={<ToolbarButton ref={moreButtonRef} label="More image actions" icon="more" size={buttonSize} />}
      >
        <DropdownMenuItem icon="ext" onSelect={onOpen}>
          Open full size
        </DropdownMenuItem>
        <DropdownMenuItem icon="link" onSelect={onCopyLink}>
          Copy image link
        </DropdownMenuItem>
        <DropdownMenuItem icon="down" onSelect={onDownload}>
          Download image
        </DropdownMenuItem>
      </DropdownMenu>
    </Toolbar>
  );
}
