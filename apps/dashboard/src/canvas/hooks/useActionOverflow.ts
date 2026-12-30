import { useLayoutEffect, useRef, useState, type RefObject } from "react";

import { selectionOverflowOf, type SelectionOverflowAction } from "../selection-overflow.ts";
import { BAR_MARGIN } from "./useBarPlacement.ts";

export type ActionOverflowItem = { readonly id: string; readonly group: number };

type OverflowLayout = {
  readonly key: string;
  readonly shown: readonly string[];
  readonly overflow: readonly string[];
};

export function useActionOverflow({
  stage,
  attribute,
  actions,
  leaveOrder,
  labelKey,
  ready = true,
  countSelector,
}: {
  readonly stage: RefObject<HTMLElement | null>;
  readonly attribute: "data-selection-action" | "data-text-action";
  readonly actions: readonly ActionOverflowItem[];
  readonly leaveOrder: readonly string[];
  readonly labelKey: string;
  readonly ready?: boolean;
  readonly countSelector?: string;
}) {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const moreProbeRef = useRef<HTMLSpanElement | null>(null);
  const separatorProbeRef = useRef<HTMLSpanElement | null>(null);
  const [stageWidth, setStageWidth] = useState<number | null>(null);
  const [layout, setLayout] = useState<OverflowLayout | null>(null);

  useLayoutEffect(() => {
    const stageElement = stage.current;
    if (stageElement === null) return;
    const measure = () => {
      const next = stageElement.clientWidth;
      setStageWidth((current) => (current === next ? current : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stageElement);
    return () => observer.disconnect();
  }, [stage]);

  const narrow = stageWidth !== null && stageWidth <= 680;
  const measureKey = `${labelKey}|${stageWidth ?? "none"}|${narrow ? "narrow" : "wide"}`;
  const needsMeasure = ready && stageWidth !== null && (layout === null || layout.key !== measureKey);
  const allIds = actions.map((action) => action.id);
  const shown = needsMeasure ? allIds : (layout?.shown ?? allIds);
  const overflow = needsMeasure ? [] : (layout?.overflow ?? []);

  useLayoutEffect(() => {
    if (!needsMeasure || stageWidth === null) return;
    const toolbar = toolbarRef.current;
    if (toolbar === null) return;
    const widths: Record<string, number> = {};
    for (const element of toolbar.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
      const id = element.getAttribute(attribute);
      if (id !== null) widths[id] = element.getBoundingClientRect().width;
    }
    const computed = getComputedStyle(toolbar);
    const gap = parseFloat(computed.columnGap || computed.gap || "0") || 0;
    const padding =
      (parseFloat(computed.paddingLeft || "0") || 0) +
      (parseFloat(computed.paddingRight || "0") || 0) +
      (parseFloat(computed.borderLeftWidth || "0") || 0) +
      (parseFloat(computed.borderRightWidth || "0") || 0);
    const separatorElement = separatorProbeRef.current?.firstElementChild;
    const separatorOuter =
      separatorElement instanceof HTMLElement
        ? separatorElement.getBoundingClientRect().width +
          (parseFloat(getComputedStyle(separatorElement).marginLeft || "0") || 0) +
          (parseFloat(getComputedStyle(separatorElement).marginRight || "0") || 0)
        : 7;
    const moreButton = moreProbeRef.current?.querySelector<HTMLButtonElement>("button") ?? null;
    const moreWidth = moreButton === null ? 32 : moreButton.getBoundingClientRect().width;
    const countElement = countSelector === undefined ? null : toolbar.querySelector<HTMLElement>(countSelector);
    const countWidth = countElement === null ? 0 : countElement.getBoundingClientRect().width + gap;
    const measured: SelectionOverflowAction[] = actions.map((action) => ({
      id: action.id,
      group: action.group,
      width: widths[action.id] ?? 0,
    }));
    const result = selectionOverflowOf({
      actions: measured,
      gap,
      separatorWidth: separatorOuter + gap,
      padding: padding + countWidth,
      moreWidth,
      availableWidth: Math.max(0, stageWidth - BAR_MARGIN * 2),
      leaveOrder,
    });
    const same =
      layout !== null &&
      layout.key === measureKey &&
      layout.shown.length === result.shown.length &&
      layout.shown.every((id, index) => id === result.shown[index]) &&
      layout.overflow.length === result.overflow.length &&
      layout.overflow.every((id, index) => id === result.overflow[index]);
    if (!same) setLayout({ key: measureKey, shown: result.shown, overflow: result.overflow });
  }, [actions, attribute, countSelector, labelKey, layout, leaveOrder, measureKey, needsMeasure, stageWidth]);

  return { stageWidth, narrow, needsMeasure, shown, overflow, toolbarRef, moreProbeRef, separatorProbeRef };
}
