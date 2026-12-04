import type { ReactNode } from "react";

import { Icon } from "@/components/ui/icon.tsx";

export type CommentMarginRailProps = {
  visible: boolean;
  onVisibleChange: (visible: boolean) => void;
  children?: ReactNode;
  className?: string;
};

/**
 * Rail container that keeps the comments column next to the document text.
 * The caller owns the shared visibility state and its persistence.
 */
export function CommentMarginRail({ visible, onVisibleChange, children, className }: CommentMarginRailProps) {
  return (
    <div
      className={[
        "comment-margin-rail",
        visible ? "comment-margin-rail-open" : "comment-margin-rail-collapsed",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="comment-margin-rail-edge">
        <span className="comment-margin-rail-line" aria-hidden="true" />
        <button
          type="button"
          className="comment-margin-rail-toggle"
          aria-label={visible ? "Hide comments" : "Show comments"}
          aria-expanded={visible}
          onClick={() => onVisibleChange(!visible)}
        >
          <Icon name="chev" className="comment-margin-rail-chevron" />
        </button>
      </div>
      <div className="comment-margin-rail-body">{children}</div>
    </div>
  );
}

export default CommentMarginRail;
