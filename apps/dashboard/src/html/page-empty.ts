export const PAGE_EMPTY_TITLE = "Nothing here yet";
export const PAGE_EMPTY_EDIT_TEXT = "Or ask your agent to make it.";
export const PAGE_EMPTY_VIEW_TEXT = "It shows up here as soon as someone adds it.";

export const pageEmptyText = (canEdit: boolean): string => (canEdit ? PAGE_EMPTY_EDIT_TEXT : PAGE_EMPTY_VIEW_TEXT);
