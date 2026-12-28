import type { DocState } from "@artiflow/domain/doc";
import type { DocReadingLinkDecision, DocReadingRefDecision } from "@artiflow/domain/doc-render";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";
import type {
  DocApplyHandler,
  DocHistoryHandlers,
  DocReadHandler,
  DocSuggestionHandlers,
} from "@artiflow/domain/doc-handlers";
import type { McpBackend } from "@artiflow/mcp-server/ports";

export type SceneDocumentInput = { artifactId: string; kind: string; scene: Scene | SceneV2; userId: string };

export type SceneDocumentRender = (input: SceneDocumentInput) => Promise<string>;

export type DocumentPdfImageResolver = (image: {
  nodeId: string;
  sha256: string;
  alt: string;
  caption: string | null;
}) => { kind: "authorized"; src: string } | { kind: "unavailable" };
export type DocumentPdfRenderInput = {
  text: string;
  title: string;
  tabId?: string;
  doc?: DocState;
  resolveImage?: DocumentPdfImageResolver;
  tabs?: readonly { tabId: string; state: DocState }[];
  allowedTabIds?: readonly string[];
  resolveInternalRef?: (ref: { nodeId: string; targetNodeId: string; label: string }) => DocReadingRefDecision;
  resolveLink?: (linkRef: { href: string; title: string | null; text: string }) => DocReadingLinkDecision;
};
export type DocumentPdfRenderOutcome =
  | { ok: true; pdf: Uint8Array }
  | { ok: false; error: "too_large" | "unavailable" | "validation"; reason: string; detail?: Record<string, unknown> };
export type DocumentPdfRender = (input: DocumentPdfRenderInput) => Promise<DocumentPdfRenderOutcome>;
export type DocumentExportImagesResolver = (input: {
  userId: string;
  artifactId: string;
  digests: readonly string[];
}) => Promise<ReadonlyMap<string, string>>;

export type ArtifactToolOptions = {
  backend: McpBackend;
  viewerHtml: () => string;
  sceneDocument?: SceneDocumentRender;
  docDocument?: (input: { text: string; revisionNumber: number; sha256: string }) => string | Promise<string>;
  documentPdf?: DocumentPdfRender;
  documentExportImages?: DocumentExportImagesResolver;
  viewerUrl?: (artifactId: string) => string;
  requireScope?: string;
  readScope?: string;
  docRead?: DocReadHandler;
  docApply?: DocApplyHandler;
  docHistory?: DocHistoryHandlers;
  docSuggestions?: DocSuggestionHandlers;
};
