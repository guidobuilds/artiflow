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
