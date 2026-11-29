import { createElement, useMemo, useState, type ReactElement } from "react";
import type { InteriorSnapshot } from "@artiflow/domain/interior-protocol";
import {
  interiorMoveTargetOf,
  type InteriorDropPlacement,
  type InteriorMoveFailure,
  type InteriorMoveRequest,
} from "@artiflow/domain/interior-move";
import {
  INTERIOR_CHEVRON_GLYPH,
  INTERIOR_LINK_GLYPH,
  INTERIOR_ROLE_GLYPH,
  INTERIOR_TREE_LIMIT,
  INTERIOR_TREE_ROOT,
  INTERIOR_TREE_UNAVAILABLE,
  interiorTreeDropPlacementOf,
  interiorTreeLimitNext,
  interiorTreeReveal,
  interiorTreeRowAcceptsChildrenOf,
  interiorTreeToggle,
  interiorTreeViewOf,
  type InteriorTreeDrop,
  type InteriorTreeRow,
  type InteriorTreeView,
} from "./interior-tree.ts";

export type InteriorLayersProps = {
  readonly snapshot: InteriorSnapshot | null;
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (id: string) => void;
  readonly onMoveNode?: (request: InteriorMoveRequest) => void;
  readonly onMoveRefusal?: (failure: InteriorMoveFailure) => void;
};

export type InteriorLayersMarkupProps = {
  readonly view: InteriorTreeView;
  readonly onToggle: (id: string) => void;
  readonly onSelect: (id: string) => void;
  readonly onShowMore: () => void;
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
  return {
    draggable: true,
    onDragStart: (event: { dataTransfer?: { setData(type: string, value: string): void; effectAllowed: string } }) => {
      if (event.dataTransfer !== undefined) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", row.id);
      }
      props.onRowDragStart?.(row.id);
    },
    onDragOver: (event: {
      preventDefault(): void;
      clientY: number;
      currentTarget: { getBoundingClientRect(): { top: number; height: number } };
    }) => {
      event.preventDefault();
      props.onRowDragOver?.(row.id, dropPlacementOf(event, row));
    },
    onDrop: (event: { preventDefault(): void }) => {
      event.preventDefault();
      props.onRowDrop?.(row.id);
    },
    onDragEnd: () => props.onRowDragEnd?.(),
  };
};

const rowElement = (row: InteriorTreeRow, props: InteriorLayersMarkupProps): ReactElement =>
  createElement(
    "li",
    {
      key: row.id,
      role: "treeitem",
      "aria-level": row.depth + 1,
      "aria-expanded": row.branch ? row.expanded : undefined,
      "aria-selected": row.selected,
      "data-node-id": row.id,
      "data-role": row.role,
      "data-link": row.link ? "true" : "false",
      "data-selected": row.selected ? "true" : "false",
      "data-dragging": props.dragging === row.id ? "true" : undefined,
      "data-drop":
        props.drop !== null && props.drop !== undefined && props.drop.id === row.id ? props.drop.placement : undefined,
      className: `canvas-interior-item${row.selected ? " canvas-interior-item-selected" : ""}`,
      ...rowDropHandlers(row, props),
    },
    createElement(
      "div",
      { className: "canvas-interior-row", style: { paddingLeft: 4 + row.depth * 12 } },
      row.branch
        ? createElement(
            "button",
            {
              type: "button",
              className: "canvas-interior-toggle",
              "aria-expanded": row.expanded,
              "aria-label": `${row.expanded ? "Collapse" : "Expand"} ${row.label}`,
              onClick: () => props.onToggle(row.id),
            },
            glyph("chev", INTERIOR_CHEVRON_GLYPH, "canvas-interior-chev"),
          )
        : createElement("span", {
            className: "canvas-interior-toggle canvas-interior-toggle-empty",
            "aria-hidden": "true",
          }),
      createElement(
        "button",
        {
          type: "button",
          className: "canvas-interior-select",
          title: row.title,
          "aria-label": `${row.role} ${row.label}`,
          onClick: () => props.onSelect(row.id),
        },
        glyph("role", INTERIOR_ROLE_GLYPH[row.role], "canvas-interior-glyph"),
        createElement("span", { className: "canvas-interior-label" }, row.label),
        row.link ? glyph("link", INTERIOR_LINK_GLYPH, "canvas-interior-link") : null,
      ),
    ),
  );

export const interiorLayersMarkup = (props: InteriorLayersMarkupProps): ReactElement => {
  const { view } = props;
  return createElement(
    "section",
    {
      className: "canvas-element-layers",
      "aria-label": "Element layers",
      "data-interior-available": view.available ? "true" : "false",
      "data-interior-truncation": view.truncation.join(" "),
    },
    createElement(
      "div",
      { className: "canvas-interior-head" },
      createElement("p", { className: "canvas-panel-heading" }, "Element layers"),
      createElement("span", { className: "canvas-interior-count" }, `${view.rows.length}/${view.total}`),
    ),
    view.available
      ? createElement(
          "ul",
          { role: "tree", "aria-label": "Element layers", className: "canvas-interior-tree" },
          view.rows.map((row) => rowElement(row, props)),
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
  onSelectNode,
  onMoveNode,
  onMoveRefusal,
}: InteriorLayersProps): ReactElement {
  const [expanded, setExpanded] = useState<readonly string[]>([INTERIOR_TREE_ROOT]);
  const [limit, setLimit] = useState(INTERIOR_TREE_LIMIT);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<InteriorTreeDrop | null>(null);
  const view = useMemo(
    () => interiorTreeViewOf({ snapshot, expanded, selected: selectedNodeId, limit }),
    [snapshot, expanded, selectedNodeId, limit],
  );
  const reset = (): void => {
    setDragging(null);
    setDrop(null);
  };
  return interiorLayersMarkup({
    dragging,
    drop,
    onRowDragStart: onMoveNode === undefined ? undefined : (id) => setDragging(id),
    onRowDragOver: onMoveNode === undefined ? undefined : (id, placement) => setDrop({ id, placement }),
    onRowDragEnd: onMoveNode === undefined ? undefined : reset,
    onRowDrop:
      onMoveNode === undefined
        ? undefined
        : (id) => {
            const source = dragging;
            const placement = drop !== null && drop.id === id ? drop.placement : null;
            reset();
            if (source === null || placement === null || snapshot === null) return;
            const resolved = interiorMoveTargetOf({ snapshot, nodeId: source, targetId: id, placement });
            if (!resolved.ok) {
              if (resolved.failure !== "unchanged" && resolved.failure !== "same-node")
                onMoveRefusal?.(resolved.failure);
              return;
            }
            onMoveNode(resolved.request);
          },
    view,
    onToggle: (id) => {
      if (expanded.includes(id)) {
        setExpanded(interiorTreeToggle(expanded, id));
        return;
      }
      setExpanded([...new Set([...interiorTreeReveal(id), ...expanded, id])]);
    },
    onSelect: (id) => onSelectNode(id),
    onShowMore: () => setLimit(interiorTreeLimitNext(limit)),
  });
}
