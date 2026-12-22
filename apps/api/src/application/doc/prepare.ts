import { createDocSubtreeGuard, DOC_LIMITS, type DocState } from "@artiflow/domain/doc";
import { markdownToDoc, type DocConversionLoss } from "@artiflow/domain/doc-markdown";
import {
  applyDocOperations,
  indexStateNodes,
  type DocGuard,
  type DocInsertableNode,
  type DocNodeRef,
  type DocParentRef,
  type DocTabOperation,
} from "@artiflow/domain/doc-operations";
import { sha256HexOfUtf8 } from "@artiflow/domain/sha256";

import type { DocRefusalBody } from "@artiflow/domain/doc-handlers";
import { operationRefusal } from "./refusals.ts";
import { NODE_ID_PATTERN, attrsOf, clone, docRecordOf, isRecord, nodeIdOfRecord, nodeListOf } from "./state-nodes.ts";

type Located = {
  node: Record<string, unknown>;
  parent: Record<string, unknown> | null;
  parentPath: readonly number[];
  index: number;
  path: readonly number[];
  nodeId: string | null;
};

const nodeAtPath = (state: DocState, path: readonly number[]): Located | null => {
  if (path.length === 0) return null;
  const root = docRecordOf(state);
  let parent: Record<string, unknown> = root;
  let current: Record<string, unknown> = root;
  let index = -1;
  for (const step of path) {
    const content = Array.isArray(current.content) ? current.content : null;
    if (content === null) return null;
    const child = content[step];
    if (!isRecord(child)) return null;
    parent = current;
    current = child;
    index = step;
  }
  return {
    node: current,
    parent,
    parentPath: path.slice(0, -1),
    index,
    path: [...path],
    nodeId: nodeIdOfRecord(current),
  };
};

const locateInState = (state: DocState, ref: unknown): Located | null => {
  if (!isRecord(ref)) return null;
  if ("nodeId" in ref) {
    if (typeof ref.nodeId !== "string" || !NODE_ID_PATTERN.test(ref.nodeId)) return null;
    const walk = (
      node: Record<string, unknown>,
      parent: Record<string, unknown> | null,
      index: number,
      path: number[],
    ): Located | null => {
      if (nodeIdOfRecord(node) === ref.nodeId)
        return { node, parent, parentPath: path.slice(0, -1), index, path, nodeId: ref.nodeId as string };
      const content = Array.isArray(node.content) ? node.content : [];
      for (let childIndex = 0; childIndex < content.length; childIndex += 1) {
        const child = content[childIndex];
        if (!isRecord(child)) continue;
        const found = walk(child, node, childIndex, path.concat(childIndex));
        if (found !== null) return found;
      }
      return null;
    };
    return walk(docRecordOf(state), null, -1, []);
  }
  if ("path" in ref) {
    if (!Array.isArray(ref.path) || ref.path.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
    return nodeAtPath(state, ref.path as number[]);
  }
  return null;
};

const nodeRefOf = (located: Located): DocNodeRef =>
  located.nodeId !== null ? { nodeId: located.nodeId } : { path: [...located.path] };

const parentRefOf = (located: Located): DocParentRef | null => {
  if (located.parent === null) return null;
  if (located.path.length === 1) return "doc";
  const parentId = nodeIdOfRecord(located.parent);
  if (parentId !== null) return { nodeId: parentId };
  return { path: located.path.slice(0, -1) };
};

const convertMarkdownSnippet = (
  state: DocState,
  artifactId: string,
  tabId: string,
  markdown: string,
  seed: string,
):
  | { ok: true; blocks: Record<string, unknown>[]; losses: DocConversionLoss[] }
  | { ok: false; refusal: DocRefusalBody } => {
  if (markdown.trim().length === 0)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "markdown_empty",
        artifactId,
        tabId,
      },
    };
  const taken = new Set(indexStateNodes(state).map((entry) => entry.nodeId));
  let minted = 0;
  const converted = markdownToDoc(markdown, {
    artifactId,
    tabId,
    mintNodeId: () => {
      for (;;) {
        const digest = sha256HexOfUtf8(`${seed}:${minted}`);
        minted += 1;
        const id = `n_${digest.slice(0, 32)}`;
        if (!taken.has(id)) {
          taken.add(id);
          return id;
        }
      }
    },
  });
  if (!converted.ok)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: converted.error.reason,
        artifactId,
        tabId,
        pointer: converted.error.pointer,
        ...(converted.error.nodeId === undefined ? {} : { nodeId: converted.error.nodeId }),
        ...(converted.error.line === undefined ? {} : { line: converted.error.line }),
        ...(converted.error.detail === undefined ? {} : { detail: converted.error.detail }),
        ...(converted.error.validation === undefined ? {} : { validation: converted.error.validation }),
      },
    };
  const blocks = nodeListOf(converted.value.state.doc.content);
  if (blocks.length === 0)
    return {
      ok: false,
      refusal: { error: "validation", message: "markdown_empty", artifactId, tabId },
    };
  return { ok: true, blocks: clone(blocks), losses: converted.value.losses };
};

export type PreparedDocOperations = {
  operations: DocTabOperation[];
  losses: DocConversionLoss[];
};

export function prepareDocTabOperations(
  initialState: DocState,
  input: { artifactId: string; tabId: string; ops: readonly unknown[]; requestKey?: string },
): { ok: true; value: PreparedDocOperations } | { ok: false; refusal: DocRefusalBody } {
  let state = initialState;
  const prepared: DocTabOperation[] = [];
  const losses: DocConversionLoss[] = [];
  const seedBase = `${input.requestKey ?? `${input.artifactId}:${input.tabId}`}:${input.artifactId}:${input.tabId}`;
  for (let opIndex = 0; opIndex < input.ops.length; opIndex += 1) {
    const raw = input.ops[opIndex];
    if (!isRecord(raw) || typeof raw.op !== "string")
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "invalid_arguments",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}`,
          expected: "operation object with an op name",
        },
      };
    const opName = raw.op;
    const guards = Array.isArray(raw.guards) ? (raw.guards as DocGuard[]) : undefined;
    let derived: DocTabOperation[];
    if (opName === "restore_state")
      return {
        ok: false,
        refusal: {
          error: "validation",
          message: "invalid_operation",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}/op`,
        },
      };
    if (opName === "insert_markdown") {
      const markdown = raw.markdown;
      if (typeof markdown !== "string")
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/markdown`,
            expected: "string",
          },
        };
      if (raw.parent === undefined || !Number.isSafeInteger(raw.index) || (raw.index as number) < 0)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}`,
            expected: "parent and non-negative index",
          },
        };
      const converted = convertMarkdownSnippet(
        state,
        input.artifactId,
        input.tabId,
        markdown,
        `${seedBase}:${opIndex}:${markdown}`,
      );
      if (!converted.ok) return { ok: false, refusal: { ...converted.refusal, opIndex } };
      losses.push(...converted.losses);
      derived = [
        {
          op: "insert_nodes",
          parent: raw.parent as DocParentRef,
          index: raw.index as number,
          nodes: converted.blocks as DocInsertableNode[],
          ...(guards === undefined ? {} : { guards }),
        },
      ];
    } else if (opName === "replace_markdown") {
      const markdown = raw.markdown;
      if (typeof markdown !== "string")
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/markdown`,
            expected: "string",
          },
        };
      const located = locateInState(state, raw.node);
      if (located === null || located.nodeId === null || located.parent === null)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: located === null ? "node_not_found" : "invalid_target",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/node`,
            ...(located?.nodeId === null || located?.nodeId === undefined ? {} : { nodeId: located.nodeId }),
          },
        };
      const converted = convertMarkdownSnippet(
        state,
        input.artifactId,
        input.tabId,
        markdown,
        `${seedBase}:${opIndex}:${markdown}`,
      );
      if (!converted.ok) return { ok: false, refusal: { ...converted.refusal, opIndex } };
      losses.push(...converted.losses);
      const [first, ...rest] = converted.blocks;
      if (first === undefined) continue;
      const firstAttrs = attrsOf(first);
      first.attrs = { ...firstAttrs, nodeId: located.nodeId };
      const replaceOp: DocTabOperation = {
        op: "replace_node",
        node: nodeRefOf(located),
        replacement: first as DocInsertableNode,
        ...(guards === undefined ? {} : { guards }),
      };
      derived = [replaceOp];
      if (rest.length > 0) {
        const parent = parentRefOf(located);
        if (parent === null)
          return {
            ok: false,
            refusal: {
              error: "invalid_operation",
              message: "invalid_target",
              artifactId: input.artifactId,
              tabId: input.tabId,
              opIndex,
              pointer: `/ops/${opIndex}/node`,
            },
          };
        derived.push({
          op: "insert_nodes",
          parent,
          index: located.index + 1,
          nodes: rest as DocInsertableNode[],
        });
      }
    } else if (opName === "set_attrs") {
      const located = locateInState(state, raw.node);
      if (located === null || located.nodeId === null)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: located === null ? "node_not_found" : "invalid_target",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/node`,
          },
        };
      if (!isRecord(raw.attrs))
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "invalid_arguments",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/attrs`,
            expected: "object",
          },
        };
      const requested = raw.attrs;
      if ("nodeId" in requested && requested.nodeId !== located.nodeId)
        return {
          ok: false,
          refusal: {
            error: "invalid_operation",
            message: "identity_mismatch",
            artifactId: input.artifactId,
            tabId: input.tabId,
            opIndex,
            pointer: `/ops/${opIndex}/attrs/nodeId`,
            nodeId: located.nodeId,
            expected: located.nodeId,
          },
        };
      const computedGuard = createDocSubtreeGuard(state, located.nodeId);
      if (!computedGuard.ok)
        return {
          ok: false,
          refusal: operationRefusal(
            {
              code: computedGuard.error.code,
              reason: computedGuard.error.reason,
              pointer: `/ops/${opIndex}/node`,
              opIndex,
              nodeId: computedGuard.error.nodeId,
              expected: computedGuard.error.expected,
              detail: computedGuard.error.detail,
              validation: computedGuard.error,
            },
            opIndex,
            input.tabId,
          ),
        };
      const currentAttrs = clone(attrsOf(located.node));
      const merged = { ...currentAttrs, ...clone(requested), nodeId: located.nodeId };
      const combinedGuards: DocGuard[] = [...(guards ?? []), { kind: "id", guard: computedGuard.value }];
      derived = [
        {
          op: "set_attrs",
          node: nodeRefOf(located),
          attrs: merged,
          guards: combinedGuards,
        },
      ];
    } else {
      derived = [clone(raw) as DocTabOperation];
    }
    for (const candidate of derived) {
      const applied = applyDocOperations(state, [candidate], { tabId: input.tabId });
      if (!applied.ok) return { ok: false, refusal: operationRefusal(applied.error, opIndex, input.tabId) };
      state = applied.value.state;
      prepared.push(candidate);
    }
    if (prepared.length > DOC_LIMITS.maxOpsPerBatch)
      return {
        ok: false,
        refusal: {
          error: "invalid_operation",
          message: "limit_exceeded",
          artifactId: input.artifactId,
          tabId: input.tabId,
          opIndex,
          pointer: `/ops/${opIndex}`,
          detail: { limit: "maxOpsPerBatch", max: DOC_LIMITS.maxOpsPerBatch },
        },
      };
  }
  return { ok: true, value: { operations: prepared, losses } };
}
