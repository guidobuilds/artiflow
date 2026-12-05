export const viewportAnchor = (docY: number, scrollY: number, frameTop: number, marginTop: number): number =>
  Math.round(docY - scrollY + (frameTop - marginTop));

export const DRAFT_FLAG_SELECTOR = "[data-comment-draft='typed'], [data-comment-input='typed']";

export type DraftFlagSource = { querySelector: (selector: string) => unknown };

export type DraftFlagTarget = { dataset: Record<string, string | undefined> };

export const draftFlagOf = (source: DraftFlagSource): "typed" | null =>
  source.querySelector(DRAFT_FLAG_SELECTOR) === null ? null : "typed";

export function publishDraftFlag(source: DraftFlagSource, target: DraftFlagTarget): "typed" | null {
  const flag = draftFlagOf(source);
  if (flag === null) delete target.dataset.commentDraft;
  else target.dataset.commentDraft = flag;
  return flag;
}

export const REVISION_STALE_ATTRIBUTE = "revisionStale";

export const republishedSince = (target: DraftFlagTarget): boolean => {
  const value = target.dataset[REVISION_STALE_ATTRIBUTE];
  return value !== undefined && value !== "";
};
