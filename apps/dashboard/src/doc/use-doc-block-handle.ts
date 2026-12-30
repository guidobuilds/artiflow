import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import {
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { DocState } from "@artiflow/domain/doc";

import { type BlockActionResult, moveBlocksToIndex } from "./doc-actions.ts";
import { topNodeAtSelection } from "./doc-selection.ts";

const topLevelBlockIdAtPos = (doc: ProseMirrorNode, pos: number): string | null => {
  const $pos = doc.resolve(pos);
  if ($pos.depth < 1) return null;
  const node = $pos.node(1);
  return typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
};

const topLevelBlockIdAtDomAnchor = (root: HTMLElement, anchor: Node): string | null => {
  const element = anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement;
  if (element === null || element === root || !root.contains(element)) return null;
  let block = element.closest("[data-node-id]");
  while (block !== null && block.parentElement !== root) {
    block = block.parentElement?.closest("[data-node-id]") ?? null;
  }
  const nodeId = block?.getAttribute("data-node-id") ?? null;
  return nodeId === null || nodeId === "" ? null : nodeId;
};

const syncSelectionFromDomForGutter = (editor: Editor): void => {
  if (editor.isDestroyed || !editor.isEditable) return;
  const root = editor.view.dom;
  const selection = root.ownerDocument.getSelection();
  const anchor = selection?.anchorNode ?? null;
  if (anchor === null) return;
  const domBlockId = topLevelBlockIdAtDomAnchor(root, anchor);
  if (domBlockId === null) return;
  let raw: number;
  try {
    raw = editor.view.posAtDOM(anchor, selection?.anchorOffset ?? 0);
  } catch {
    return;
  }
  const doc = editor.state.doc;
  const clamped = Math.max(0, Math.min(raw, doc.content.size));
  const candidate = TextSelection.near(doc.resolve(clamped));
  if (!(candidate instanceof TextSelection)) return;
  const targetId = topLevelBlockIdAtPos(doc, candidate.from);
  if (targetId === null || targetId !== domBlockId) return;
  if (targetId === topNodeAtSelection(editor).nodeId) return;
  if (editor.state.selection.eq(candidate)) return;
  editor.view.dispatch(editor.state.tr.setSelection(candidate).setMeta("addToHistory", false));
};

export type DocHandleMenuInput = {
  touchInput: boolean;
  editorRef: RefObject<Editor | null>;
};

export function useDocHandleMenu({ touchInput, editorRef }: DocHandleMenuInput) {
  const handleMenuRef = useRef(false);
  const dragRef = useRef<{
    blockId: string;
    startX: number;
    startY: number;
    dragging: boolean;
    pointerId: number;
    ids: string[];
  } | null>(null);
  const [handleMenuOpen, setHandleMenuOpenState] = useState(false);
  const handleMenuWasOpenRef = useRef(false);
  const setHandleMenuOpen = useCallback((open: boolean): void => {
    if (open && dragRef.current !== null) return;
    handleMenuRef.current = open;
    setHandleMenuOpenState(open);
  }, []);
  useLayoutEffect(() => {
    const wasOpen = handleMenuWasOpenRef.current;
    handleMenuWasOpenRef.current = handleMenuOpen;
    if (!wasOpen || handleMenuOpen || !touchInput) return;
    const current = editorRef.current;
    if (current === null || current.isDestroyed) return;
    if (document.activeElement !== current.view.dom) current.view.focus();
  }, [handleMenuOpen, touchInput]);

  return { dragRef, handleMenuOpen, setHandleMenuOpen };
}

export type DocBlockHandleInput = {
  reading: boolean;
  touchInput: boolean;
  editorRef: RefObject<Editor | null>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  localStateRef: RefObject<DocState>;
  dragRef: RefObject<{
    blockId: string;
    startX: number;
    startY: number;
    dragging: boolean;
    pointerId: number;
    ids: string[];
  } | null>;
  localState: DocState;
  protectedNodes: string[];
  activeBlockId: string | null;
  hoverBlockId: string | null;
  setHoverBlockId: Dispatch<SetStateAction<string | null>>;
  selectedBlocks: string[];
  setHandleMenuOpen: (open: boolean) => void;
  runAction: (
    action: (state: DocState) => BlockActionResult,
    options?: { focusNew?: boolean; restoreFocus?: boolean },
  ) => BlockActionResult | null;
  selectBlock: (blockId: string, range: boolean, toggle: boolean) => void;
  disabledReason: string | undefined;
};

export function useDocBlockHandle({
  reading,
  touchInput,
  editorRef,
  scrollerRef,
  stageRef,
  localStateRef,
  dragRef,
  localState,
  protectedNodes,
  activeBlockId,
  hoverBlockId,
  setHoverBlockId,
  selectedBlocks,
  setHandleMenuOpen,
  runAction,
  selectBlock,
  disabledReason,
}: DocBlockHandleInput) {
  const dropRef = useRef<{ insertionIndex: number } | null>(null);
  const [gutterTop, setGutterTop] = useState<number | null>(null);
  const [dragBlockId, setDragBlockId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ top: number } | null>(null);

  const firstBlockId = localState.doc.content[0]?.attrs.nodeId ?? null;
  const gutterBlockId = hoverBlockId ?? activeBlockId ?? (touchInput ? firstBlockId : null);

  const updateGutterPosition = useCallback(() => {
    const currentEditor = editorRef.current;
    const stage = stageRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || stage === null || gutterBlockId === null) {
      setGutterTop(null);
      return;
    }
    const nodes = Array.from(currentEditor.view.dom.querySelectorAll<HTMLElement>("[data-node-id]"));
    const element =
      nodes.find(
        (candidate) => candidate.dataset.nodeId === gutterBlockId && candidate.parentElement === currentEditor.view.dom,
      ) ?? nodes.find((candidate) => candidate.dataset.nodeId === gutterBlockId);
    if (element === undefined) {
      setGutterTop(null);
      return;
    }
    const rect = element.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    setGutterTop(rect.top - stageRect.top);
  }, [gutterBlockId]);

  useLayoutEffect(() => {
    updateGutterPosition();
  }, [updateGutterPosition, localState, selectedBlocks, protectedNodes, reading]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const onScroll = (): void => updateGutterPosition();
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      scroller?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [updateGutterPosition]);

  const onEditorPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === "touch") return;
    const currentEditor = editorRef.current;
    if (currentEditor === null || currentEditor.isDestroyed) return;
    const dom = currentEditor.view.dom;
    if (!(event.target instanceof Element) || !dom.contains(event.target)) return;
    let element: Element | null = event.target;
    while (element !== null && element.parentElement !== dom && element !== dom) element = element.parentElement;
    const nodeId = element instanceof HTMLElement && element.parentElement === dom ? element.dataset.nodeId : undefined;
    if (typeof nodeId === "string" && nodeId !== hoverBlockId) setHoverBlockId(nodeId);
  };

  const readDropTarget = (_clientX: number, clientY: number): void => {
    const currentEditor = editorRef.current;
    const stage = stageRef.current;
    if (currentEditor === null || currentEditor.isDestroyed || stage === null) return;
    const elements = Array.from(currentEditor.view.dom.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && typeof child.dataset.nodeId === "string",
    );
    if (elements.length === 0) {
      dropRef.current = null;
      setDropIndicator(null);
      return;
    }
    const blocks = localStateRef.current.doc.content.map((node) => node.attrs.nodeId);
    const stageRect = stage.getBoundingClientRect();
    const firstRect = elements[0]!.getBoundingClientRect();
    if (clientY <= firstRect.top) {
      const index = blocks.indexOf(elements[0]!.dataset.nodeId ?? "");
      dropRef.current = { insertionIndex: index === -1 ? 0 : index };
      setDropIndicator({ top: firstRect.top - stageRect.top });
      return;
    }
    for (let position = 0; position < elements.length; position += 1) {
      const element = elements[position]!;
      const rect = element.getBoundingClientRect();
      const index = blocks.indexOf(element.dataset.nodeId ?? "");
      if (index === -1) continue;
      if (clientY < rect.top) {
        dropRef.current = { insertionIndex: index };
        setDropIndicator({ top: rect.top - stageRect.top });
        return;
      }
      if (clientY <= rect.bottom) {
        const after = clientY > rect.top + rect.height / 2;
        dropRef.current = { insertionIndex: after ? index + 1 : index };
        setDropIndicator({ top: (after ? rect.bottom : rect.top) - stageRect.top });
        return;
      }
    }
    const lastElement = elements[elements.length - 1]!;
    const lastRect = lastElement.getBoundingClientRect();
    const lastIndex = blocks.indexOf(lastElement.dataset.nodeId ?? "");
    dropRef.current = { insertionIndex: lastIndex === -1 ? blocks.length : lastIndex + 1 };
    setDropIndicator({ top: lastRect.bottom - stageRect.top });
  };

  const onHandlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (gutterBlockId === null) return;
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      selectBlock(gutterBlockId, event.shiftKey, event.metaKey || event.ctrlKey);
      return;
    }
    if (disabledReason !== undefined || event.button !== 0) return;
    event.preventDefault();
    const ids = selectedBlocks.includes(gutterBlockId) && selectedBlocks.length > 0 ? selectedBlocks : [gutterBlockId];
    dragRef.current = {
      blockId: gutterBlockId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      pointerId: event.pointerId,
      ids,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onHandlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const info = dragRef.current;
    if (info === null || info.pointerId !== event.pointerId) return;
    if (!info.dragging && Math.hypot(event.clientX - info.startX, event.clientY - info.startY) > 5) {
      info.dragging = true;
      setDragBlockId(info.blockId);
      setHandleMenuOpen(false);
    }
    if (info.dragging) readDropTarget(event.clientX, event.clientY);
  };

  const onHandlePointerEnd = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean): void => {
    const info = dragRef.current;
    if (info === null || info.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (
      typeof event.currentTarget.releasePointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (cancelled || info.dragging) {
      const drop = dropRef.current;
      dropRef.current = null;
      setDropIndicator(null);
      setDragBlockId(null);
      if (!cancelled && drop !== null) {
        runAction((state) => moveBlocksToIndex(state, info.ids, drop.insertionIndex));
      }
      return;
    }
    setHandleMenuOpen(true);
  };

  const onGutterPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.pointerType !== "touch") return;
      const current = editorRef.current;
      if (current === null || current.isDestroyed || !current.isEditable) return;
      syncSelectionFromDomForGutter(current);
    },
    [editorRef],
  );

  return {
    gutterTop,
    dragBlockId,
    dropIndicator,
    gutterBlockId,
    onEditorPointerMove,
    onGutterPointerDownCapture,
    onHandlePointerDown,
    onHandlePointerMove,
    onHandlePointerEnd,
  };
}
