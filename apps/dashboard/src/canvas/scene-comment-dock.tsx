import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { CommentField } from "@/components/comments/comment-field.tsx";

import { useSceneDockFocusReturn } from "./hooks/useSceneDockFocusReturn.ts";
import { canvasCommentBoxPlacement } from "./interior-comments.ts";
import { useScenePins } from "./scene-comments.tsx";

export function SceneCommentDock() {
  const pins = useScenePins();
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const draft = pins?.draft ?? null;
  const stage = pins?.stageRef?.current ?? null;
  const boxRef = useRef<HTMLDivElement>(null);
  const composing = draft !== null || pins?.interiorComposing === true;
  useSceneDockFocusReturn({ composing, commentsOpen: pins?.commentsOpen === true });
  useLayoutEffect(() => {
    if (pins === null || draft === null) {
      setStyle(null);
      return;
    }
    const place = () => {
      const node = document.querySelector<HTMLElement>("[data-scene-draft]");
      if (node === null) {
        setStyle(null);
        return;
      }
      const marker = node.getBoundingClientRect();
      if (pins.kind !== "canvas" || stage === null) {
        const rect = marker;
        const bounds = stage?.getBoundingClientRect();
        const left = bounds?.left ?? 0;
        const top = bounds?.top ?? 0;
        const right = bounds?.right ?? window.innerWidth;
        const bottom = bounds?.bottom ?? window.innerHeight;
        const width = Math.min(270, Math.max(180, right - left - 16));
        const maxLeft = Math.max(left + 8, right - width - 8);
        const maxTop = Math.max(top + 8, bottom - 120);
        setStyle({
          position: "fixed",
          left: Math.max(left + 8, Math.min(rect.right + 8, maxLeft)),
          top: Math.max(top + 8, Math.min(rect.top, maxTop)),
          width,
          zIndex: 40,
        });
        return;
      }
      const bounds = stage.getBoundingClientRect();
      const box = boxRef.current;
      const width = 270;
      const height = box?.offsetHeight ?? 0;
      const placed = canvasCommentBoxPlacement({
        anchorX: marker.right - bounds.left,
        anchorY: marker.top - bounds.top,
        stageWidth: bounds.width,
        stageHeight: bounds.height,
        width,
        height,
      });
      setStyle({
        position: "fixed",
        left: bounds.left + placed.left,
        top: bounds.top + placed.top,
        width,
        zIndex: 40,
      });
    };
    place();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    if (boxRef.current !== null) observer?.observe(boxRef.current);
    if (stage !== null) observer?.observe(stage);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [draft, pins, pins?.layoutKey, stage]);
  if (pins === null || draft === null || !pins.permission.create) return null;
  return (
    <div ref={boxRef} data-scene-comment-dock="" className="comment-new-box" style={style ?? undefined}>
      <CommentField
        key={`${draft.anchor.kind}:${draft.frameId}:${draft.left}:${draft.top}`}
        mode="new"
        bare
        autoFocus
        onSubmit={pins.submitDraft}
        onCancel={pins.cancelDraft}
      />
    </div>
  );
}
