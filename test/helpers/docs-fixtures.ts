import { readFileSync } from "node:fs";

export const DOCS_FIXTURE_DIR = new URL("../fixtures/docs/", import.meta.url);

export type DocsFixtureDocument =
  | "unicode-shareable.md"
  | "links.md"
  | "tables.md"
  | "alignment.md"
  | "navigation.md"
  | "publication-initial.md"
  | "publication-draft.md"
  | "alignment-intent.json"
  | "scenarios.json"
  | "image.png"
  | "image-allowed.png";

export type DocsTabBlock = {
  blockId: string;
  line: number;
  endLine: number;
  hash: string;
  content: string;
};

export type DocsTabComment = {
  id: string;
  tabId: string | null;
  parentId: string | null;
  body: string;
};

export type DocsTab = {
  tabId: string;
  name: string;
  markdown: string;
  blocks: DocsTabBlock[];
  anchors: Array<{
    commentId: string;
    tabId: string | null;
    anchor: { kind: "block"; blockId: string; offset: number; quotedText: string };
  }>;
  comments: DocsTabComment[];
};

export type DocsScenarios = {
  schemaVersion: number;
  artifactId: string;
  tabs: { sharedBlockId: string; tabs: DocsTab[] };
  offlineIds: {
    valid: string[];
    duplicate: string;
    malformed: string[];
    expectedRefusal: {
      code: string;
      cause: string;
      nodeId: string;
      tabId: string;
      pointer: string;
      atomic: boolean;
    };
  };
  oppositeMoves: {
    sourceTabId: string;
    targetTabId: string;
    sourceBaseSeq: number;
    targetBaseSeq: number;
    moves: Array<{
      id: string;
      from: string;
      to: string;
      nodeIds: string[];
      baseSeq: Record<string, number>;
      idempotencyKey: string;
    }>;
    expected: {
      lockOrder: string;
      winner: number;
      loser: { code: string; hasCurrentSourceSeq: boolean; hasCurrentTargetSeq: boolean; writes: number };
      deadlock: boolean;
    };
  };
  conversionBoundary: {
    tabId: string;
    boundarySeq: number;
    snapshots: Array<{
      revisionId: string;
      seqFrom: number;
      seqTo: number;
      formatVersion: number;
      schemaVersion?: number;
      text?: string;
      doc?: { type: string; content?: unknown[] };
    }>;
    operations: Array<{ seq: number; opFormat: string; ops: unknown[] }>;
    expectedTextAt: Record<string, string>;
    restoreChecks: Array<{ revisionId: string; side: string; formatVersion: number; v1BytesUnchanged: boolean }>;
  };
  docDraftExport: {
    tabId: string;
    formatVersion: number;
    schemaVersion: number;
    sourceSeq: number;
    doc: { type: string; content?: unknown[] };
    expectedMarkdown: string;
    allowedFormats: string[];
    lossyFormats: string[];
  };
  unsupportedVersion: {
    tabId: string;
    formatVersion: number;
    schemaVersion: number;
    expectedRefusal: { code: string; formatVersion: number; atomic: boolean; writes: number };
  };
  assetLeak: {
    publicToken: string;
    allowedTabs: string[];
    leakedAsset: {
      sha256: string;
      contentType: string;
      referencedBy: { tabId: string; scope: string };
      expectedPublicStatus: number;
    };
    allowedAsset: {
      sha256: string;
      contentType: string;
      referencedBy: { tabId: string; scope: string };
      expectedPublicStatus: number;
    };
  };
  concurrency: {
    tabId: string;
    baseSeq: number;
    baseText: string;
    mcpWrite: { authorKind: string; authorId: string; ops: unknown[]; idempotencyKey: string; expectedSeq: number };
    yjsFlush: { authorKind: string; authorId: string; text: string; idempotencyKey: string; expectedOutcome: string };
    restartBetweenCommitAndAck: { idempotencyKey: string; expectedReplayed: boolean; duplicateSeq: boolean };
    sameKeyDifferentPayload: { idempotencyKey: string; expectedRefusal: string };
  };
};

export function docsFixture(name: DocsFixtureDocument): string {
  return readFileSync(new URL(name, DOCS_FIXTURE_DIR), "utf8");
}

export function docsFixtureBytes(name: DocsFixtureDocument): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, DOCS_FIXTURE_DIR)));
}

export function docsScenarios(): DocsScenarios {
  return JSON.parse(docsFixture("scenarios.json")) as DocsScenarios;
}
