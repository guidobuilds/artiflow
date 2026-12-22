import { verifyDocSubtreeGuard, type DocState } from "./doc.ts";
import type { DocGuard, DocOperationErrorReason } from "./doc-operations-types.ts";
import { isPlainObject, nodeIdOf } from "./doc-nodes.ts";
import { assertNodeId, fail, findNodeByPath } from "./doc-operations-tree.ts";

const verifyGuardObject = (state: DocState, guard: unknown, pointer: string, guardIndex: number): void => {
  const verified = verifyDocSubtreeGuard(state, guard);
  if (verified.ok) return;
  fail({
    code: verified.error.code === "unsupported_document_version" ? "unsupported_document_version" : "doc_invalid",
    reason: verified.error.reason as DocOperationErrorReason,
    pointer: `${pointer}${verified.error.pointer}`,
    ...(verified.error.nodeId === undefined ? {} : { nodeId: verified.error.nodeId }),
    ...(verified.error.expected === undefined ? {} : { expected: verified.error.expected }),
    detail: { ...verified.error.detail, guardIndex },
    validation: verified.error,
  });
};

export const verifyGuards = (
  state: DocState,
  guards: readonly DocGuard[] | undefined,
  pointerBase = "/guards",
): void => {
  if (guards === undefined) return;
  if (!Array.isArray(guards)) {
    return fail({ reason: "invalid_guard", pointer: pointerBase, expected: "array of guards" });
  }
  for (let index = 0; index < guards.length; index += 1) {
    const pointer = `${pointerBase}/${index}`;
    const guard = guards[index];
    if (!isPlainObject(guard)) {
      return fail({ reason: "invalid_guard", pointer, expected: "guard object" });
    }
    if (guard.kind === "id") {
      if (!("guard" in guard)) {
        return fail({ reason: "invalid_guard", pointer: `${pointer}/guard`, expected: "subtree guard" });
      }
      verifyGuardObject(state, guard.guard, `${pointer}/guard`, index);
      continue;
    }
    if (guard.kind === "position") {
      const path = guard.path;
      if (
        !Array.isArray(path) ||
        path.length === 0 ||
        path.some((value) => !Number.isSafeInteger(value) || value < 0)
      ) {
        return fail({
          reason: "invalid_guard",
          pointer: `${pointer}/path`,
          expected: "non-empty array of content indices",
        });
      }
      const expectedNodeId = assertNodeId(guard.nodeId, `${pointer}/nodeId`);
      const located = findNodeByPath(state, path as number[]);
      if (located === null) {
        return fail({
          reason: "position_out_of_bounds",
          pointer: `${pointer}/path`,
          detail: { path, guardIndex: index },
        });
      }
      const actualNodeId = nodeIdOf(located.node);
      if (actualNodeId !== expectedNodeId) {
        return fail({
          reason: "guard_mismatch",
          pointer: `${pointer}/nodeId`,
          ...(actualNodeId === undefined ? {} : { nodeId: actualNodeId }),
          expected: expectedNodeId,
          detail: { path, guardIndex: index, actualNodeId: actualNodeId ?? null },
        });
      }
      if (guard.guard !== undefined) {
        if (!isPlainObject(guard.guard) || guard.guard.nodeId !== expectedNodeId) {
          return fail({
            reason: "invalid_guard",
            pointer: `${pointer}/guard/nodeId`,
            nodeId: expectedNodeId,
            detail: { guardIndex: index },
          });
        }
        verifyGuardObject(state, guard.guard, `${pointer}/guard`, index);
      }
      continue;
    }
    return fail({
      reason: "invalid_guard",
      pointer: `${pointer}/kind`,
      expected: "id or position",
      detail: { guardIndex: index },
    });
  }
};
