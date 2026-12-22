import type { DocPortFailure } from "./port.ts";
import type { DocRefusalBody } from "@artiflow/domain/doc-handlers";

export const failureRefusal = (failure: DocPortFailure, artifactId: string, tabId?: string): DocRefusalBody => {
  const {
    ok: _ok,
    kind,
    reason,
    ...rest
  } = failure as { ok?: false; kind: string; reason: string } & Record<string, unknown>;
  const error = kind === "operation_rejected" ? "invalid_operation" : kind;
  return {
    error,
    message: reason,
    artifactId,
    ...(tabId === undefined ? {} : { tabId }),
    ...rest,
  };
};

export const operationRefusal = (
  error: {
    code: string;
    reason: string;
    pointer: string;
    opIndex: number;
    tabId?: string;
    nodeId?: string;
    expected?: string;
    detail?: Record<string, unknown>;
    validation?: unknown;
    currentSeq?: number;
    currentSourceSeq?: number;
    currentTargetSeq?: number;
  },
  opIndex: number,
  tabId: string,
): DocRefusalBody => {
  if (error.code === "concurrent_edit")
    return {
      error: "concurrent_edit",
      message: error.reason,
      tabId: error.tabId ?? tabId,
      opIndex,
      pointer: error.pointer,
      ...(error.currentSeq === undefined ? {} : { currentSeq: error.currentSeq }),
      ...(error.currentSourceSeq === undefined ? {} : { currentSourceSeq: error.currentSourceSeq }),
      ...(error.currentTargetSeq === undefined ? {} : { currentTargetSeq: error.currentTargetSeq }),
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    };
  if (error.code === "unsupported_document_version")
    return {
      error: "validation",
      message: "unsupported_document_version",
      tabId: error.tabId ?? tabId,
      opIndex,
      pointer: error.pointer,
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    };
  return {
    error: "invalid_operation",
    message: error.reason,
    tabId: error.tabId ?? tabId,
    opIndex,
    pointer: error.pointer,
    ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
    ...(error.expected === undefined ? {} : { expected: error.expected }),
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(error.validation === undefined ? {} : { validation: error.validation }),
  };
};
