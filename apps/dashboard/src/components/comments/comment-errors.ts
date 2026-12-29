export const CONFLICT_MESSAGE =
  "This artifact changed since this page loaded. Reload to comment on the revision you can see.";

export function commentErrorMessage(code: string | undefined): string {
  return code === "forbidden"
    ? "Read-only: the server refused this comment action."
    : code === "anchor_mismatch" || code === "invalid_anchor" || code === "unsupported_anchor_kind"
      ? "The source changed. Select the text again; your comment is kept here."
      : code === "too_large"
        ? "Use at most 4,000 characters in a comment and 2,000 in a quote."
        : code === "revision_conflict" || code === "expected_revision_required"
          ? CONFLICT_MESSAGE
          : "Could not confirm this comment action. Refresh comments to check before retrying.";
}

export type CommentAction =
  "sent" | "saved" | "resolved" | "reopened" | "assigned" | "deleted" | "attached" | "reaction";

export function commentActionError(action: CommentAction, code: string | undefined): string {
  if (code === "forbidden") return "Your access changed. You can no longer do this.";
  if (code === "comment_not_found" || code === "not_found") return "This comment no longer exists.";
  if (code === "unknown_mention" || code === "unknown_assignee")
    return "Someone in this comment can no longer be mentioned or assigned.";
  if (code === "too_large" || code === "anchor_mismatch" || code === "invalid_anchor" || code === "unknown_node")
    return commentErrorMessage(code === "unknown_node" ? "anchor_mismatch" : code);
  const lead = action === "reaction" ? "Reaction not saved" : `Not ${action}`;
  return `${lead}. Check your connection and try again.`;
}
