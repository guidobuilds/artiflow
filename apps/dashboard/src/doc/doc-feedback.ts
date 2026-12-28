type DocToastAction = { label: string; onAction: () => void };

type DocToastOptions = {
  tone?: "success" | "info" | "progress" | "error";
  key?: string;
  action?: DocToastAction;
};

export type DocNotify = (message: string, options?: DocToastOptions) => void;

export type DocHintTarget = "link" | "lists" | "comment-header" | "comment-panel";

export type DocHintState = { target: DocHintTarget; message: string };

export type DocSuggestionStatus = "" | "Suggestion pending" | "Sending suggestion…" | "Suggestion sent";

export type DocFeedback = {
  notify: DocNotify;
  dismiss: (key?: string) => void;
  hint: (target: DocHintTarget, message: string) => void;
  dismissHint: () => void;
  setSuggestionStatus: (status: DocSuggestionStatus) => void;
};

export const DOC_TOAST_KEYS = {
  copy: "doc:copy",
  publish: "doc:publish",
  title: "doc:title",
  pdf: "doc:pdf-export",
  protection: "doc:protection",
  section: "doc:section",
  reference: "doc:reference",
  toc: "doc:toc",
  tablePaste: "doc:table-paste",
  imageDownload: "doc:image-download",
  action: "doc:action",
  edit: "doc:edit",
  sync: "doc:sync",
  undo: "doc:undo",
  suggestion: "doc:suggestion",
} as const;
