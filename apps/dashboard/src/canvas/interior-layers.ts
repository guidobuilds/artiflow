import { createElement, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import {
  interiorMoveTargetOf,
  type InteriorDropPlacement,
  type InteriorMoveFailure,
  type InteriorMoveRequest,
} from "@artiflow/domain/interior-move";
import { Icon } from "@/components/ui/icon.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip.tsx";

import {
  INTERIOR_CHEVRON_GLYPH,
  INTERIOR_LINK_GLYPH,
  INTERIOR_ROLE_GLYPH,
  INTERIOR_TREE_LIMIT,
  INTERIOR_TREE_ROOT,
  INTERIOR_TREE_UNAVAILABLE,
  interiorTreeDropPlacementOf,
  interiorTreeFocusAfterOf,
  interiorTreeFocusStepOf,
  interiorTreeLimitNext,
  interiorTreeReveal,
  interiorTreeRowAcceptsChildrenOf,
  interiorTreeToggle,
  interiorTreeTypeSearchOf,
  interiorTreeViewOf,
  type InteriorTreeDrop,
  type InteriorTreeRow,
  type InteriorTreeView,
} from "./interior-tree.ts";

const INTERIOR_TREE_KEY_SEARCH_MS = 500;

export const INTERIOR_LAYERS_NARROW_WIDTH = 681;

export const interiorLayersNarrowOf = (width: number): boolean => width > 0 && width <= INTERIOR_LAYERS_NARROW_WIDTH;

export const interiorLayersRevealOf = (
  previousSelection: string | null | undefined,
  selection: string | null,
  previousNarrow: boolean | undefined,
  narrow: boolean,
): "selection" | "flip" | null => {
  if (selection === null) return null;
  if (previousNarrow !== undefined && previousNarrow !== narrow) return "flip";
  if (previousSelection !== selection) return "selection";
  return null;
};

export type InteriorTreeKeyEvent = {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly preventDefault?: () => void;
  readonly stopPropagation?: () => void;
};

export type InteriorTreeSearch = {
  readonly query: string;
  readonly at: number;
};

export type InteriorTreeKeyAction = {
  readonly handled: boolean;
  readonly focusId: string | null;
  readonly openId: string | null;
  readonly closeId: string | null;
  readonly selectId: string | null;
  readonly selectArtboard: boolean;
  readonly search: InteriorTreeSearch;
};

export const interiorTreeIndentOf = (depth: number): number =>
  4 + Math.min(Math.max(0, depth), 5) * 12 + Math.max(0, depth - 5) * 4;

export const interiorTreeKeyActionOf = (input: {
  readonly event: InteriorTreeKeyEvent;
  readonly rows: readonly InteriorTreeRow[];
  readonly focusedId: string | null;
  readonly search: InteriorTreeSearch;
  readonly now: number;
}): InteriorTreeKeyAction => {
  const event = input.event;
  const key = String(event.key ?? "");
  const idle: InteriorTreeKeyAction = {
    handled: false,
    focusId: null,
    openId: null,
    closeId: null,
    selectId: null,
    selectArtboard: false,
    search: input.search,
  };
  if (event.ctrlKey === true || event.metaKey === true || event.altKey === true) return idle;
  if (key === "" || key === "Escape" || key === "Delete" || key === "Backspace") return idle;
  const row = input.rows.find((entry) => entry.id === input.focusedId) ?? null;
  const handled = (
    patch: Partial<{
      readonly focusId: string | null;
      readonly openId: string | null;
      readonly closeId: string | null;
      readonly selectId: string | null;
      readonly selectArtboard: boolean;
      readonly search: InteriorTreeSearch;
    }> = {},
  ): InteriorTreeKeyAction => {
    event.preventDefault?.();
    event.stopPropagation?.();
    return { ...idle, handled: true, ...patch };
  };
  if (key === "ArrowDown") {
    return handled({ focusId: interiorTreeFocusStepOf(input.rows, input.focusedId, "next") });
  }
  if (key === "ArrowUp") {
    return handled({ focusId: interiorTreeFocusStepOf(input.rows, input.focusedId, "previous") });
  }
  if (key === "Home") return handled({ focusId: interiorTreeFocusStepOf(input.rows, input.focusedId, "first") });
  if (key === "End") return handled({ focusId: interiorTreeFocusStepOf(input.rows, input.focusedId, "last") });
  if (key === "ArrowRight") {
    if (row !== null && row.branch && !row.expanded) return handled({ openId: row.id });
    if (row !== null && row.branch && row.expanded) {
      const child = input.rows.find((entry) => entry.parentId === row.id);
      return handled({ focusId: child?.id ?? null });
    }
    return handled();
  }
  if (key === "ArrowLeft") {
    if (row !== null && row.branch && row.expanded && !row.forcedOpen) return handled({ closeId: row.id });
    if (row !== null && row.parentId !== null) return handled({ focusId: row.parentId });
    return handled();
  }
  if (key === "Enter" || key === " " || key === "Spacebar") {
    if (row?.artboard === true) return handled({ selectArtboard: true });
    return handled({ selectId: row?.id ?? input.focusedId });
  }
  if (key.length === 1) {
    const previous = input.now - input.search.at > INTERIOR_TREE_KEY_SEARCH_MS ? "" : input.search.query;
    const query = `${previous}${key}`;
    const search: InteriorTreeSearch = { query, at: input.now };
    const match = interiorTreeTypeSearchOf(input.rows, input.focusedId, query, previous !== "");
    return handled({ focusId: match, search });
  }
  return idle;
};

export type InteriorLayersProps = {
  readonly snapshot: InteriorSnapshot | null;
  readonly selectedNodeId: string | null;
  readonly artboardName?: string;
  readonly artboardSelected?: boolean;
  readonly narrow?: boolean;
  readonly onSelectNode: (id: string) => void;
  readonly onSelectArtboard?: () => void;
  readonly onMoveNode?: (request: InteriorMoveRequest) => void;
  readonly onMoveRefusal?: (failure: InteriorMoveFailure) => void;
};

export type InteriorLayersMarkupProps = {
  readonly view: InteriorTreeView;
  readonly narrow?: boolean;
  readonly focusedId?: string | null;
  readonly treeRef?: RefObject<unknown>;
  readonly onToggle: (id: string) => void;
  readonly onSelect: (id: string) => void;
  readonly onSelectArtboard?: () => void;
  readonly onShowMore: () => void;
  readonly onFocusRow?: (id: string) => void;
  readonly onKeyDownRow?: (event: InteriorTreeKeyEvent, row: InteriorTreeRow) => void;
  readonly onBlurTree?: (event: { readonly relatedTarget?: unknown }) => void;
  readonly dragging?: string | null;
  readonly drop?: InteriorTreeDrop | null;
  readonly onRowDragStart?: (id: string) => void;
  readonly onRowDragOver?: (id: string, placement: InteriorDropPlacement) => void;
  readonly onRowDragEnd?: () => void;
  readonly onRowDrop?: (id: string) => void;
};

const glyph = (key: string, path: string, className: string): ReactElement =>
  createElement(
    "svg",
    {
      key,
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.5,
      strokeLinecap: "square",
      strokeLinejoin: "miter",
      className,
    },
    createElement("path", { d: path }),
  );

const dropPlacementOf = (
  event: {
    readonly clientY: number;
    readonly currentTarget: { getBoundingClientRect(): { top: number; height: number } };
  },
  row: InteriorTreeRow,
): InteriorDropPlacement => {
  const rect = event.currentTarget.getBoundingClientRect();
  return interiorTreeDropPlacementOf({
    pointerY: event.clientY,
    top: rect.top,
    height: rect.height,
    container: interiorTreeRowAcceptsChildrenOf(row),
  });
};

const rowDropHandlers = (row: InteriorTreeRow, props: InteriorLayersMarkupProps): Record<string, unknown> => {
  if (props.onRowDragStart === undefined) return {};
  const handlers: Record<string, unknown> = {
    onDragOver: (event: {
      preventDefault(): void;
      clientY: number;
      currentTarget: { getBoundingClientRect(): { top: number; height: number } };
    }) => {
      event.preventDefault();
      props.onRowDragOver?.(row.id, row.artboard ? "inside" : dropPlacementOf(event, row));
    },
    onDrop: (event: { preventDefault(): void }) => {
      event.preventDefault();
      props.onRowDrop?.(row.artboard ? props.view.bodyId : row.id);
    },
    onDragEnd: () => props.onRowDragEnd?.(),
  };
  if (row.artboard) return handlers;
  return {
    ...handlers,
    draggable: true,
    onDragStart: (event: { dataTransfer?: { setData(type: string, value: string): void; effectAllowed: string } }) => {
      if (event.dataTransfer !== undefined) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", row.id);
      }
      props.onRowDragStart?.(row.id);
    },
  };
};

const rowElement = (row: InteriorTreeRow, props: InteriorLayersMarkupProps, tabStopId: string | null): ReactElement => {
  const chevron = row.branch
    ? createElement(
        "span",
        {
          className: "canvas-interior-toggle",
          "aria-hidden": "true",
          onClick: (event?: { stopPropagation?: () => void }) => {
            event?.stopPropagation?.();
            props.onToggle(row.id);
          },
        },
        glyph("chev", INTERIOR_CHEVRON_GLYPH, "canvas-interior-chev"),
      )
    : createElement("span", {
        className: "canvas-interior-toggle canvas-interior-toggle-empty",
        "aria-hidden": "true",
      });
  const icon = row.artboard
    ? createElement(Icon, { name: "artboard", className: "canvas-interior-glyph" })
    : glyph("role", INTERIOR_ROLE_GLYPH[row.role], "canvas-interior-glyph");
  const named =
    row.name === null
      ? null
      : createElement(
          "span",
          { className: "canvas-interior-named" },
          createElement("span", { className: "canvas-interior-quote", "aria-hidden": "true" }, "“"),
          createElement("bdi", { className: "canvas-interior-name" }, row.name),
          createElement("span", { className: "canvas-interior-quote", "aria-hidden": "true" }, "”"),
        );
  const number =
    row.number === null ? null : createElement("span", { className: "canvas-interior-number" }, String(row.number));
  const label = row.artboard
    ? createElement(
        "span",
        { className: "canvas-interior-label" },
        createElement("bdi", { className: "canvas-interior-name" }, row.name ?? "Artboard"),
      )
    : createElement(
        "span",
        { className: "canvas-interior-label" },
        createElement("span", { className: "canvas-interior-type" }, row.word),
        named === null ? null : " ",
        named,
        number === null ? null : " ",
        number,
      );
  const content = createElement(
    "div",
    {
      className: "canvas-interior-row",
      style: { "--canvas-interior-indent": `${interiorTreeIndentOf(row.depth)}px` },
    },
    chevron,
    icon,
    label,
    row.link ? glyph("link", INTERIOR_LINK_GLYPH, "canvas-interior-link") : null,
  );
  const item = createElement(
    "li",
    {
      role: "treeitem",
      "aria-level": row.depth + 1,
      "aria-expanded": row.branch ? row.expanded : undefined,
      "aria-selected": row.selected,
      "aria-label": row.accessibleName,
      "data-node-id": row.id,
      "data-role": row.role,
      "data-type": row.type,
      "data-link": row.link ? "true" : "false",
      "data-hidden": row.hidden ? "true" : undefined,
      "data-selected": row.selected ? "true" : "false",
      "data-dragging": props.dragging === row.id ? "true" : undefined,
      "data-drop":
        props.drop !== null && props.drop !== undefined && props.drop.id === row.id ? props.drop.placement : undefined,
      tabIndex: row.id === tabStopId ? 0 : -1,
      className: `canvas-interior-item${row.selected ? " canvas-interior-item-selected" : ""}${row.hidden ? " canvas-interior-item-hidden" : ""}`,
      onClick: () => {
        if (row.artboard) {
          if (props.onSelectArtboard !== undefined) props.onSelectArtboard();
          else props.onSelect(row.id);
          return;
        }
        props.onSelect(row.id);
      },
      onFocus: () => props.onFocusRow?.(row.id),
      onKeyDown: (event: InteriorTreeKeyEvent) => props.onKeyDownRow?.(event, row),
      ...rowDropHandlers(row, props),
    },
    content,
  );
  return createElement(
    Tooltip,
    { key: row.id, disableHoverableContent: true },
    createElement(TooltipTrigger, { asChild: true }, item),
    createElement(
      TooltipContent,
      { side: "right", className: "canvas-interior-tooltip" },
      row.name ?? row.word,
      createElement("div", { className: "canvas-interior-tooltip-tag" }, `<${row.tag}>`),
    ),
  );
};

export const interiorLayersMarkup = (props: InteriorLayersMarkupProps): ReactElement => {
  const { view } = props;
  const focusedId = props.focusedId;
  const visibleFocused =
    focusedId !== null && focusedId !== undefined && view.rows.some((row) => row.id === focusedId) ? focusedId : null;
  const tabStopId = visibleFocused ?? view.rows.find((row) => row.selected)?.id ?? view.rows[0]?.id ?? null;
  return createElement(
    "section",
    {
      className: "canvas-element-layers",
      "aria-label": "Element layers",
      ...(props.narrow === true ? { "data-narrow": "true" } : {}),
      "data-interior-available": view.available ? "true" : "false",
      "data-interior-truncation": view.truncation.join(" "),
    },
    createElement(
      "div",
      { className: "canvas-interior-head" },
      createElement("p", { className: "canvas-panel-heading" }, "Element layers"),
      createElement("span", { className: "canvas-interior-count" }, `${view.shown}/${view.total}`),
    ),
    view.available
      ? createElement(
          "ul",
          {
            role: "tree",
            "aria-label": "Element layers",
            className: "canvas-interior-tree",
            ref: props.treeRef as never,
            onBlur: (event: { relatedTarget?: unknown }) => props.onBlurTree?.(event),
          },
          view.rows.map((row) => rowElement(row, props, tabStopId)),
        )
      : createElement("p", { className: "canvas-interior-empty", role: "status" }, INTERIOR_TREE_UNAVAILABLE),
    view.footer === null ? null : createElement("p", { className: "canvas-interior-footer" }, view.footer),
    view.more === 0
      ? null
      : createElement(
          "button",
          { type: "button", className: "canvas-interior-more", onClick: () => props.onShowMore() },
          `Show more (${view.more})`,
        ),
  );
};

export function InteriorLayers({
  snapshot,
  selectedNodeId,
  artboardName,
  artboardSelected,
  narrow,
  onSelectNode,
  onSelectArtboard,
  onMoveNode,
  onMoveRefusal,
}: InteriorLayersProps): ReactElement {
  const [expanded, setExpanded] = useState<readonly string[]>([INTERIOR_TREE_ROOT]);
  const [limit, setLimit] = useState(INTERIOR_TREE_LIMIT);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<InteriorTreeDrop | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const treeRef = useRef<unknown>(null);
  const focusInsideRef = useRef(false);
  const searchRef = useRef<InteriorTreeSearch>({ query: "", at: 0 });
  const view = useMemo(
    () =>
      interiorTreeViewOf({
        snapshot,
        expanded,
        selected: selectedNodeId,
        artboardName,
        artboardSelected,
        limit,
      }),
    [snapshot, expanded, selectedNodeId, artboardName, artboardSelected, limit],
  );
  const previousRowsRef = useRef<readonly InteriorTreeRow[]>(view.rows);
  const selectionKey =
    selectedNodeId !== null ? `node:${selectedNodeId}` : artboardSelected === true ? "artboard" : null;
  const narrowNow = narrow === true;
  const previousSelectionRef = useRef<string | null | undefined>(undefined);
  const previousNarrowRef = useRef<boolean | undefined>(undefined);
  const revealSelectedRowDom = (force = false): void => {
    const root = treeRef.current as {
      readonly querySelector?: (selector: string) => unknown;
    } | null;
    if (root === null || root === undefined || typeof root.querySelector !== "function") return;
    const target = root.querySelector('[role="treeitem"][aria-selected="true"]') as {
      readonly querySelector?: (selector: string) => unknown;
      readonly scrollIntoView?: (options: {
        readonly block: "nearest";
        readonly inline: "nearest";
        readonly behavior: "instant" | "smooth";
      }) => void;
    } | null;
    if (target === null || target === undefined || typeof target.scrollIntoView !== "function") return;
    if (!force) {
      const inner = target.querySelector?.(".canvas-interior-row") as {
        readonly getBoundingClientRect?: () => { readonly height: number };
      } | null;
      if (inner === null || inner === undefined) return;
      const computedStyle = (
        globalThis as {
          readonly getComputedStyle?: (element: unknown) => { readonly getPropertyValue?: (name: string) => string };
        }
      ).getComputedStyle;
      if (typeof computedStyle !== "function") return;
      const minHeight = Number.parseFloat(computedStyle(inner).getPropertyValue?.("min-height") ?? "");
      const height = inner.getBoundingClientRect?.().height ?? 0;
      if (!(Number.isFinite(minHeight) && minHeight > 0 && height > minHeight + 0.5)) return;
    }
    const matchMedia = (globalThis as { readonly matchMedia?: (query: string) => { readonly matches: boolean } })
      .matchMedia;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reduced ? "instant" : "smooth" });
  };
  const focusRowDom = (id: string, preventScroll: boolean): void => {
    const root = treeRef.current as {
      readonly querySelectorAll?: (selector: string) => ArrayLike<unknown>;
    } | null;
    if (root === null || root === undefined || typeof root.querySelectorAll !== "function") return;
    const elements = Array.from(root.querySelectorAll('[role="treeitem"]'));
    for (const entry of elements) {
      const target = entry as {
        readonly getAttribute?: (name: string) => string | null;
        readonly focus?: (options?: { readonly preventScroll?: boolean }) => void;
      };
      if (target.getAttribute?.("data-node-id") === id && typeof target.focus === "function") {
        target.focus({ preventScroll });
        return;
      }
    }
  };
  useLayoutEffect(() => {
    const reveal = interiorLayersRevealOf(
      previousSelectionRef.current,
      selectionKey,
      previousNarrowRef.current,
      narrowNow,
    );
    previousSelectionRef.current = selectionKey;
    previousNarrowRef.current = narrowNow;
    if (reveal === "flip") revealSelectedRowDom(true);
    else if (reveal === "selection") revealSelectedRowDom();
    const previous = previousRowsRef.current;
    previousRowsRef.current = view.rows;
    if (focusedId === null) return;
    if (view.rows.some((row) => row.id === focusedId)) return;
    const target = interiorTreeFocusAfterOf({
      previousRows: previous,
      nextRows: view.rows,
      focusedId,
    });
    if (target === null) {
      setFocusedId(null);
      return;
    }
    setFocusedId(target);
    if (!focusInsideRef.current) return;
    focusRowDom(target, true);
  }, [view.rows, focusedId, selectionKey, narrowNow]);
  const reset = (): void => {
    setDragging(null);
    setDrop(null);
  };
  const selectRow = (row: InteriorTreeRow): void => {
    if (row.artboard) {
      if (onSelectArtboard !== undefined) onSelectArtboard();
      else onSelectNode(row.id);
      return;
    }
    onSelectNode(row.id);
  };
  const onKeyDownRow = (event: InteriorTreeKeyEvent, row: InteriorTreeRow): void => {
    const action = interiorTreeKeyActionOf({
      event,
      rows: view.rows,
      focusedId: row.id,
      search: searchRef.current,
      now: Date.now(),
    });
    searchRef.current = action.search;
    if (!action.handled) return;
    if (action.openId !== null) {
      const openId = action.openId;
      setExpanded((current) => [...new Set([...interiorTreeReveal(openId), ...current, openId])]);
    }
    if (action.closeId !== null) {
      const closeId = action.closeId;
      setExpanded((current) => current.filter((id) => id !== closeId));
    }
    if (action.selectArtboard) selectRow(row);
    else if (action.selectId !== null) onSelectNode(action.selectId);
    if (action.focusId !== null) {
      focusInsideRef.current = true;
      setFocusedId(action.focusId);
      focusRowDom(action.focusId, false);
    }
  };
  return interiorLayersMarkup({
    dragging,
    drop,
    focusedId,
    narrow,
    treeRef,
    onToggle: (id) => {
      if (expanded.includes(id)) {
        setExpanded(interiorTreeToggle(expanded, id));
        return;
      }
      setExpanded([...new Set([...interiorTreeReveal(id), ...expanded, id])]);
    },
    onSelect: (id) => onSelectNode(id),
    onSelectArtboard,
    onFocusRow: (id) => {
      focusInsideRef.current = true;
      setFocusedId(id);
    },
    onBlurTree: (event) => {
      const next = event.relatedTarget;
      const root = treeRef.current as { readonly contains?: (node: unknown) => boolean } | null;
      const inside =
        next !== null &&
        next !== undefined &&
        root !== null &&
        root !== undefined &&
        typeof root.contains === "function" &&
        root.contains(next);
      if (!inside) focusInsideRef.current = false;
    },
    onKeyDownRow,
    onShowMore: () => setLimit(interiorTreeLimitNext(limit)),
    onRowDragStart: onMoveNode === undefined ? undefined : (id) => setDragging(id),
    onRowDragOver: onMoveNode === undefined ? undefined : (id, placement) => setDrop({ id, placement }),
    onRowDragEnd: onMoveNode === undefined ? undefined : reset,
    onRowDrop:
      onMoveNode === undefined
        ? undefined
        : (targetId) => {
            const source = dragging;
            const placement = drop !== null ? drop.placement : null;
            reset();
            if (source === null || placement === null || snapshot === null) return;
            const resolved = interiorMoveTargetOf({ snapshot, nodeId: source, targetId, placement });
            if (!resolved.ok) {
              if (resolved.failure !== "unchanged" && resolved.failure !== "same-node")
                onMoveRefusal?.(resolved.failure);
              return;
            }
            onMoveNode(resolved.request);
          },
    view,
  });
}
