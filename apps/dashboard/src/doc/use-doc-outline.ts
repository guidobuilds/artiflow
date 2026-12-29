import type { Editor } from "@tiptap/react";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import type { DocState } from "@artiflow/domain/doc";
import type { DocOutlineEntry } from "@artiflow/domain/doc-navigation";

import { outlineOpenByDefault } from "./doc-side-panel.tsx";
import { useNarrowViewport } from "./doc-viewport-hooks.ts";

export type DocOutlinePanelInput = {
  focusVisibleToggle: (label: string) => void;
  panelOpen?: boolean;
};

const OUTLINE_BESIDE_PANEL = "(max-width: 1543px)";

export function useDocOutlinePanel({ focusVisibleToggle, panelOpen = false }: DocOutlinePanelInput) {
  const tight = useNarrowViewport(OUTLINE_BESIDE_PANEL);
  const [besidePanel, setBesidePanel] = useState(false);
  useEffect(() => {
    if (!panelOpen) setBesidePanel(false);
  }, [panelOpen]);
  const [outlineOpen, setOutlineOpen] = useState(() =>
    outlineOpenByDefault(typeof window === "undefined" ? 1440 : window.innerWidth),
  );
  const outlineExplicitRef = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(min-width: 1280px)");
    const onChange = (event: MediaQueryListEvent): void => {
      if (outlineExplicitRef.current) return;
      setOutlineOpen(event.matches);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  const closeOutline = useCallback((): void => {
    outlineExplicitRef.current = true;
    setOutlineOpen(false);
    focusVisibleToggle("Show outline");
  }, [focusVisibleToggle]);
  const openOutline = useCallback((): void => {
    outlineExplicitRef.current = true;
    setOutlineOpen(true);
    setBesidePanel(true);
  }, []);

  return { outlineOpen: outlineOpen && (!panelOpen || !tight || besidePanel), closeOutline, openOutline };
}

export type DocActiveHeadingInput = {
  editorRef: RefObject<Editor | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  localState: DocState;
  currentOutline: DocOutlineEntry[];
  editor: Editor;
};

export function useDocActiveHeading({
  editorRef,
  scrollerRef,
  localState,
  currentOutline,
  editor,
}: DocActiveHeadingInput) {
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    let frame = 0;
    const update = (): void => {
      frame = 0;
      const content = editorRef.current?.view.dom ?? null;
      if (content === null) return;
      const threshold = scroller.getBoundingClientRect().top + 140;
      const headings = Array.from(content.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
      const headingIdOf = (heading: HTMLElement): string | null =>
        heading.getAttribute("data-node-id") ??
        heading.closest<HTMLElement>("[data-node-id]")?.getAttribute("data-node-id") ??
        null;
      let active: string | null = null;
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (maxScroll > 2 && scroller.scrollTop >= maxScroll - 2) {
        const last = headings[headings.length - 1];
        active = last === undefined ? null : headingIdOf(last);
      } else {
        for (const heading of headings) {
          if (heading.getBoundingClientRect().top <= threshold) {
            active = headingIdOf(heading) ?? active;
          } else break;
        }
      }
      setActiveHeadingId(active ?? currentOutline[0]?.nodeId ?? null);
    };
    const onScroll = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [currentOutline, editor, localState]);

  return { activeHeadingId };
}
