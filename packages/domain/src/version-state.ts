export type VersionState = {
  content: "draft" | "published";
  draftSeq: number;
  publishedSeq: number;
  revisionId: string | null;
  unpublished: boolean;
};

export type DraftVersion = { draftSeq: number; publishedSeq: number; revisionId: string | null };

export const versionStateOf = (version: DraftVersion & { content: "draft" | "published" }): VersionState => ({
  content: version.content,
  draftSeq: version.draftSeq,
  publishedSeq: version.publishedSeq,
  revisionId: version.revisionId,
  unpublished: version.draftSeq > version.publishedSeq,
});
