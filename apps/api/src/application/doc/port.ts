import type { DocDocumentOperation } from "@artiflow/domain/doc-operations";
import type { DocState } from "@artiflow/domain/doc";

import type { DocToolCaller } from "@artiflow/domain/doc-handlers";

export type DocDraftView = {
  artifactId: string;
  tabId: string;
  seq: number;
  publishedSeq: number;
  revisionId: string | null;
  state: DocState;
  protectedNodes: readonly string[];
};

export type DocReadCall = {
  artifactId: string;
  tabId?: string;
  caller: DocToolCaller;
};

export type DocPortFailure = {
  ok: false;
  kind: string;
  reason: string;
  opIndex?: number;
  tabId?: string;
  nodeId?: string;
  pointer?: string;
  detail?: Record<string, unknown>;
  validation?: unknown;
  currentSeq?: number;
  currentSourceSeq?: number;
  currentTargetSeq?: number;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

export type DocPortResult<T> = { ok: true; value: T } | DocPortFailure;

export type DocWriteTransportInput = {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  requestKey: string;
  toolInputDigest: string;
  appliedOps: number;
  operations: readonly DocDocumentOperation[];
  caller: DocToolCaller;
};

export type DocWriteTransportValue = {
  artifactId: string;
  requestKey: string;
  replayed: boolean;
  tabs: readonly { tabId: string; seq: number; digest: string }[];
  affectedTabIds: readonly string[];
  documentDigest: string;
  appliedOps?: number;
};

export type DocWriteReplayInput = {
  artifactId: string;
  tabId: string;
  baseSeq: number;
  requestKey: string;
  toolInputDigest: string;
  caller: DocToolCaller;
};

export type DocWriteTransport = {
  readonly surface: "mcp" | "plugin" | "api";
  readForWrite(input: DocReadCall): Promise<DocPortResult<DocDraftView>>;
  replay(input: DocWriteReplayInput): Promise<DocPortResult<DocWriteTransportValue | null>>;
  write(input: DocWriteTransportInput): Promise<DocPortResult<DocWriteTransportValue>>;
};

export type DocReadPorts = {
  readDraft(input: DocReadCall): Promise<DocPortResult<DocDraftView>>;
};

export type DocApplyPorts = {
  writeTransport?: DocWriteTransport;
};
