export const COMMENT_MAIN_TAB = "main";

export type TabbedCommentRow = { id: string; parentId: string | null; tabId: string | null };

export const storedCommentTab = (tabId: string | null | undefined, mainTab = COMMENT_MAIN_TAB): string | null =>
  tabId === null || tabId === undefined || tabId === mainTab ? null : tabId;

export const commentTabOf = (row: { tabId: string | null }, mainTab = COMMENT_MAIN_TAB): string =>
  row.tabId ?? mainTab;

export const commentsOnTab = <T extends TabbedCommentRow>(
  rows: readonly T[],
  tabId: string | null | undefined,
  mainTab = COMMENT_MAIN_TAB,
): T[] => {
  const scope = storedCommentTab(tabId, mainTab);
  const roots = new Set(
    rows.filter((row) => row.parentId === null && (row.tabId ?? null) === scope).map((row) => row.id),
  );
  return rows.filter((row) => (row.parentId === null ? roots.has(row.id) : roots.has(row.parentId)));
};
