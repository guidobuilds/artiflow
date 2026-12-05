export const HTML_REFRESH_MS = 8000;

export type HtmlRevisionIdentity = {
  readonly revisionNumber: number;
  readonly sha256: string;
};

export type HtmlRefreshDecision = "stay" | "reload" | "defer";

const sameRevision = (seen: HtmlRevisionIdentity, next: HtmlRevisionIdentity): boolean =>
  seen.revisionNumber === next.revisionNumber && seen.sha256 === next.sha256;

export function htmlRefreshDecision(input: {
  pinned: boolean;
  seen: HtmlRevisionIdentity | null;
  next: HtmlRevisionIdentity | null;
  draftHasText: boolean;
}): HtmlRefreshDecision {
  if (input.pinned) return "stay";
  if (input.seen === null || input.next === null) return "stay";
  if (sameRevision(input.seen, input.next)) return "stay";
  return input.draftHasText ? "defer" : "reload";
}

export function htmlFollowStamp(input: {
  pinned: boolean;
  seen: HtmlRevisionIdentity | null;
  next: HtmlRevisionIdentity | null;
  draftHasText: boolean;
  followed: string | null;
}): string | null {
  if (htmlRefreshDecision(input) !== "reload" || input.next === null) return input.followed;
  return `${input.next.revisionNumber}:${input.next.sha256}`;
}
