export type PageConflict =
  | { readonly stage: "loading" }
  | { readonly stage: "pick" }
  | { readonly stage: "failed" }
  | { readonly stage: "blocked"; readonly reason: string };

export const CONFLICT_PICK_PILL = "The page changed. Click where you want to comment";
export const CONFLICT_LOAD_MESSAGE = "Couldn’t load the new version. Try again";
export const CONFLICT_EMPTY_REASON = "This page is empty, so there is nothing to comment on.";
export const CONFLICT_READONLY_REASON = "You can no longer comment on this page.";
export const CONFLICT_OLD_VERSION_REASON = "Go back to the current version to comment";

export const conflictBoxMessage = (conflict: PageConflict | null): string | null =>
  conflict === null
    ? null
    : conflict.stage === "failed"
      ? CONFLICT_LOAD_MESSAGE
      : conflict.stage === "blocked"
        ? conflict.reason
        : null;
