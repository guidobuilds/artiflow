import assert from "node:assert/strict";
import { test } from "node:test";

import { validateDocState, type DocState } from "@artiflow/domain/doc";
import type { DocDocumentOperation, DocTabOperation } from "@artiflow/domain/doc-operations";
import {
  authorizeDocAccess,
  authorizeDocOperations,
  authorizeDocProtectionChange,
  authorizeDocRead,
  authorizeDocReplay,
  deriveDocAuthorKind,
  docAuthorLabel,
  type DocPermissionActor,
} from "@artiflow/domain/doc-permissions";

import {
  deriveApiDocActor,
  deriveDocActor,
  deriveDocActorFromPayload,
  deriveMcpDocActor,
  derivePluginDocActor,
  deriveWebDocActor,
  docActorLabel,
  findClientAuthorshipField,
} from "../apps/api/src/identity/doc-actor.ts";

const nodeIdOf = (value: number): string => `n_${value.toString(16).padStart(32, "0")}`;

const paragraph = (nodeId: string, text: string) => ({
  type: "paragraph" as const,
  attrs: { nodeId },
  content: [{ type: "text" as const, text }],
});

const list = (nodeId: string, itemId: string, childId: string, text: string) => ({
  type: "bulletList" as const,
  attrs: { nodeId },
  content: [
    {
      type: "listItem" as const,
      attrs: { nodeId: itemId },
      content: [paragraph(childId, text)],
    },
  ],
});

const table = (tableId: string, rowId: string, headerId: string, cellId: string) => ({
  type: "table" as const,
  attrs: { nodeId: tableId, columns: [{ key: "c1", label: "C1", type: "text", formula: null }] },
  content: [
    {
      type: "tableRow" as const,
      attrs: { nodeId: rowId },
      content: [{ type: "tableHeader" as const, attrs: { nodeId: headerId }, content: [paragraph(cellId, "H")] }],
    },
  ],
});

const stateOf = (content: unknown[]): DocState => {
  const result = validateDocState({
    formatVersion: 2,
    kind: "doc",
    doc: { type: "doc", attrs: { schemaVersion: 1 }, content },
  });
  assert.equal(result.ok, true, result.ok ? "" : `${result.error.reason} at ${result.error.pointer}`);
  if (!result.ok) throw new Error("invalid fixture");
  return result.value;
};

const passwordNode = nodeIdOf(1);
const siblingNode = nodeIdOf(2);
const listNode = nodeIdOf(10);
const itemNode = nodeIdOf(11);
const childNode = nodeIdOf(12);
const tableNode = nodeIdOf(20);
const rowNode = nodeIdOf(21);
const headerNode = nodeIdOf(22);
const cellNode = nodeIdOf(23);
const otherTabNode = nodeIdOf(30);
const otherListNode = nodeIdOf(31);
const otherItemNode = nodeIdOf(32);
const otherChildNode = nodeIdOf(33);

const mainState = stateOf([
  paragraph(passwordNode, "Protegido"),
  paragraph(siblingNode, "Libre"),
  list(listNode, itemNode, childNode, "Hijo"),
  table(tableNode, rowNode, headerNode, cellNode),
]);

const otherState = stateOf([
  paragraph(otherTabNode, "Destino"),
  list(otherListNode, otherItemNode, otherChildNode, "Contenedor"),
]);

const agentActor = (overrides: Partial<DocPermissionActor> = {}): DocPermissionActor => ({
  authorId: "user-a",
  authorKind: "agent",
  surface: "mcp",
  scopes: ["artifacts:read", "artifacts:write"],
  ...overrides,
});

const humanActor = (overrides: Partial<DocPermissionActor> = {}): DocPermissionActor => ({
  authorId: "user-a",
  authorKind: "person",
  surface: "web",
  ...overrides,
});

const writeRequest = (
  operation: DocTabOperation,
  options: { protectedNodes?: string[]; actor?: DocPermissionActor; role?: string; tabId?: string } = {},
) => ({
  actor: options.actor ?? agentActor(),
  role: options.role ?? "owner",
  tabs: [
    {
      tabId: options.tabId ?? "main",
      state: mainState,
      protectedNodes: options.protectedNodes ?? [],
    },
  ],
  operations: [
    {
      kind: "tab_batch" as const,
      tabId: options.tabId ?? "main",
      baseSeq: 0,
      operations: [operation],
    },
  ] satisfies DocDocumentOperation[],
});

test("roles and channel scopes decide read, replay, write and protection access", () => {
  for (const role of ["owner", "editor"]) {
    for (const actor of [
      humanActor(),
      agentActor(),
      agentActor({ surface: "api" }),
      agentActor({ surface: "plugin" }),
    ]) {
      assert.deepEqual(authorizeDocAccess({ actor, role, mode: "write" }), { ok: true });
      assert.deepEqual(authorizeDocAccess({ actor, role, mode: "read" }), { ok: true });
      assert.deepEqual(authorizeDocReplay({ actor, role }), { ok: true });
      assert.deepEqual(authorizeDocRead({ actor, role }), { ok: true });
    }
  }
  for (const role of ["reader", "commenter"]) {
    const denied = authorizeDocAccess({ actor: humanActor(), role, mode: "write" });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.reason, "artifact_forbidden");
    assert.deepEqual(authorizeDocAccess({ actor: humanActor(), role, mode: "read" }), { ok: true });
  }
  const none = authorizeDocAccess({ actor: humanActor(), role: "none", mode: "read" });
  assert.equal(none.ok, false);
  if (!none.ok) assert.equal(none.reason, "artifact_forbidden");
  const invalidRole = authorizeDocAccess({ actor: humanActor(), role: "admin", mode: "read" });
  assert.equal(invalidRole.ok, false);
  if (!invalidRole.ok) assert.equal(invalidRole.reason, "unknown_role");

  const noScope = authorizeDocAccess({
    actor: agentActor({ scopes: ["artifacts:read"] }),
    role: "owner",
    mode: "write",
  });
  assert.equal(noScope.ok, false);
  if (!noScope.ok) {
    assert.equal(noScope.kind, "forbidden");
    assert.equal(noScope.reason, "insufficient_scope");
    assert.deepEqual(noScope.detail, { requiredScope: "artifacts:write", surface: "mcp" });
  }
  const emptyScopes = authorizeDocAccess({
    actor: agentActor({ surface: "api", scopes: [] }),
    role: "editor",
    mode: "read",
  });
  assert.equal(emptyScopes.ok, false);
  if (!emptyScopes.ok) assert.equal(emptyScopes.reason, "insufficient_scope");
  assert.deepEqual(authorizeDocAccess({ actor: humanActor({ scopes: [] }), role: "editor", mode: "write" }), {
    ok: true,
  });
  const explicitScopes = authorizeDocAccess({
    actor: agentActor(),
    role: "owner",
    mode: "write",
    scopes: ["artifacts:read"],
  });
  assert.equal(explicitScopes.ok, false);
  if (!explicitScopes.ok) assert.equal(explicitScopes.reason, "insufficient_scope");
});

test("protection management is reserved to people with write role and scope", () => {
  assert.deepEqual(authorizeDocProtectionChange({ actor: humanActor(), role: "owner" }), { ok: true });
  assert.deepEqual(authorizeDocProtectionChange({ actor: humanActor(), role: "editor" }), { ok: true });
  const reader = authorizeDocProtectionChange({ actor: humanActor(), role: "reader" });
  assert.equal(reader.ok, false);
  if (!reader.ok) assert.equal(reader.reason, "artifact_forbidden");
  for (const surface of ["mcp", "plugin", "api"] as const) {
    const agent = authorizeDocProtectionChange({
      actor: agentActor({ surface }),
      role: "owner",
    });
    assert.equal(agent.ok, false);
    if (!agent.ok) assert.equal(agent.reason, "agent_cannot_manage_protection");
  }
  const scope = authorizeDocProtectionChange({
    actor: agentActor({ scopes: [] }),
    role: "owner",
  });
  assert.equal(scope.ok, false);
  if (!scope.ok) assert.equal(scope.reason, "insufficient_scope");
});

const editProtectedOperation = (): DocTabOperation => ({
  op: "replace_range",
  target: { nodeId: passwordNode },
  start: 0,
  end: 3,
  content: [{ type: "text" as const, text: "otro" }],
});

test("non-web channels fail closed for missing, empty and invalid scopes in every decision", () => {
  const decisions = [
    (actor: DocPermissionActor) => authorizeDocAccess({ actor, role: "owner", mode: "write" }),
    (actor: DocPermissionActor) => authorizeDocAccess({ actor, role: "owner", mode: "read" }),
    (actor: DocPermissionActor) => authorizeDocRead({ actor, role: "editor" }),
    (actor: DocPermissionActor) => authorizeDocReplay({ actor, role: "editor" }),
    (actor: DocPermissionActor) => authorizeDocProtectionChange({ actor, role: "owner" }),
    (actor: DocPermissionActor) =>
      authorizeDocOperations({ ...writeRequest(editProtectedOperation(), { actor }), actor, role: "owner" }),
  ];
  for (const surface of ["mcp", "plugin", "api"] as const) {
    const base = { authorId: "user-a", authorKind: "agent" as const, surface };
    const missing: DocPermissionActor = base;
    const explicitUndefined: DocPermissionActor = { ...base, scopes: undefined };
    const empty: DocPermissionActor = { ...base, scopes: [] };
    const readOnly: DocPermissionActor = { ...base, scopes: ["artifacts:read"] };
    for (const actor of [missing, explicitUndefined, empty]) {
      for (const decide of decisions) {
        const result = decide(actor);
        assert.equal(result.ok, false, `${surface} should deny`);
        if (!result.ok) {
          assert.equal(result.kind, "forbidden", surface);
          assert.equal(result.reason, "insufficient_scope", surface);
        }
      }
    }
    const readOnlyWrite = authorizeDocAccess({ actor: readOnly, role: "owner", mode: "write" });
    assert.equal(readOnlyWrite.ok, false);
    if (!readOnlyWrite.ok) assert.equal(readOnlyWrite.reason, "insufficient_scope");
    const readOnlyProtection = authorizeDocProtectionChange({ actor: readOnly, role: "owner" });
    assert.equal(readOnlyProtection.ok, false);
    if (!readOnlyProtection.ok) assert.equal(readOnlyProtection.reason, "insufficient_scope");
    const readOnlyRead = authorizeDocRead({ actor: readOnly, role: "owner" });
    assert.deepEqual(readOnlyRead, { ok: true });
    const readOnlyReplay = authorizeDocReplay({ actor: readOnly, role: "owner" });
    assert.deepEqual(readOnlyReplay, { ok: true });
    for (const scopes of ["artifacts:write", [42], [null], { write: true }] as unknown[]) {
      const invalid: DocPermissionActor = { ...base, scopes } as never;
      for (const decide of decisions) {
        const result = decide(invalid);
        assert.equal(result.ok, false, `${surface} invalid scopes should deny`);
        if (!result.ok) {
          assert.equal(result.kind, "validation", surface);
          assert.equal(result.reason, "scopes_invalid", surface);
        }
      }
    }
    const valid: DocPermissionActor = { ...base, scopes: ["artifacts:read", "artifacts:write"] };
    assert.deepEqual(authorizeDocAccess({ actor: valid, role: "owner", mode: "write" }), { ok: true });
    assert.deepEqual(authorizeDocRead({ actor: valid, role: "reader" }), { ok: true });
    const validReadOnly: DocPermissionActor = { ...base, scopes: ["artifacts:read"] };
    assert.deepEqual(authorizeDocRead({ actor: validReadOnly, role: "owner" }), { ok: true });
  }
  assert.deepEqual(
    authorizeDocAccess({
      actor: { authorId: "user-a", authorKind: "person", surface: "web" },
      role: "editor",
      mode: "write",
    }),
    { ok: true },
  );
  assert.deepEqual(
    authorizeDocAccess({
      actor: { authorId: "user-a", authorKind: "person", surface: "web" },
      role: "reader",
      mode: "read",
    }),
    { ok: true },
  );
});

test("client authorship scanning is bounded and typed on excessive depth without accepting hidden fields", () => {
  let deep: Record<string, unknown> = {};
  const root = deep;
  for (let index = 0; index < 5000; index += 1) {
    const next: Record<string, unknown> = {};
    deep.next = next;
    deep = next;
  }
  deep.authorId = "hidden";
  const deepResult = deriveDocActorFromPayload({
    authenticated: {
      userId: "user-1",
      channel: "mcp",
      scopes: ["artifacts:write"],
      sessionId: "session-1",
      incarnation: "incarnation-1",
    },
    payload: root,
  });
  assert.equal(deepResult.ok, false);
  if (!deepResult.ok) {
    assert.equal(deepResult.kind, "validation");
    assert.equal(deepResult.reason, "payload_depth_exceeded");
    assert.ok(typeof deepResult.pointer === "string" && deepResult.pointer.length < 2048);
  }
  let emptyDeep: Record<string, unknown> = {};
  const emptyRoot = emptyDeep;
  for (let index = 0; index < 5000; index += 1) {
    const next: Record<string, unknown> = {};
    emptyDeep.next = next;
    emptyDeep = next;
  }
  const emptyResult = deriveDocActorFromPayload({
    authenticated: { userId: "user-1", channel: "web", sessionId: "session-1", incarnation: "incarnation-1" },
    payload: emptyRoot,
  });
  assert.equal(emptyResult.ok, false);
  if (!emptyResult.ok) {
    assert.equal(emptyResult.kind, "validation");
    assert.equal(emptyResult.reason, "payload_depth_exceeded");
  }
  let nested: Record<string, unknown> = {};
  const nestedRoot = nested;
  for (let index = 0; index < 5; index += 1) {
    const next: Record<string, unknown> = {};
    nested.next = next;
    nested = next;
  }
  nested.surface = "web";
  const hidden = deriveDocActorFromPayload({
    authenticated: { userId: "user-1", channel: "web", sessionId: "session-1", incarnation: "incarnation-1" },
    payload: nestedRoot,
  });
  assert.equal(hidden.ok, false);
  if (!hidden.ok) {
    assert.equal(hidden.kind, "validation");
    assert.equal(hidden.reason, "client_authorship_not_allowed");
    assert.equal(hidden.pointer, "/next/next/next/next/next/surface");
  }
});

test("identity is derived from authenticated user and channel, never client authorship", () => {
  assert.equal(deriveDocAuthorKind("web"), "person");
  assert.equal(deriveDocAuthorKind("mcp"), "agent");
  assert.equal(docAuthorLabel({ name: "Guido", surface: "mcp" }), "Guido (MCP)");
  assert.equal(docAuthorLabel({ name: "Guido", surface: "plugin" }), "Guido (Plugin)");
  assert.equal(docAuthorLabel({ name: "Guido", surface: "api" }), "Guido (API)");
  assert.equal(docAuthorLabel({ name: "Guido", surface: "web" }), "Guido (Web)");

  const web = deriveWebDocActor({ userId: "user-1", sessionId: "session-1", incarnation: "inc-1" });
  assert.deepEqual(web, {
    ok: true,
    actor: {
      authorId: "user-1",
      authorKind: "person",
      surface: "web",
      sessionId: "session-1",
      incarnation: "inc-1",
    },
  });
  const mcp = deriveMcpDocActor({
    claims: { userId: "user-1", scopes: ["artifacts:write"] },
    sessionId: "mcp-session",
    incarnation: "mcp-inc",
  });
  assert.deepEqual(mcp, {
    ok: true,
    actor: {
      authorId: "user-1",
      authorKind: "agent",
      surface: "mcp",
      sessionId: "mcp-session",
      incarnation: "mcp-inc",
      scopes: ["artifacts:write"],
    },
  });
  assert.equal(docActorLabel({ name: "Guido", actor: (mcp as { ok: true; actor: never }).actor }), "Guido (MCP)");
  const absent = deriveMcpDocActor({ claims: { userId: null, scopes: ["artifacts:write"] } });
  assert.equal(absent.ok, false);
  if (!absent.ok) assert.equal(absent.kind, "unauthorized");
  const plugin = derivePluginDocActor({
    userId: "user-2",
    scopes: ["artifacts:read"],
    sessionId: "plugin-session",
    incarnation: "plugin-inc",
  });
  assert.equal(plugin.ok, true);
  if (plugin.ok) {
    assert.equal(plugin.actor.surface, "plugin");
    assert.equal(plugin.actor.authorKind, "agent");
  }
  const api = deriveApiDocActor({
    userId: "user-3",
    scopes: ["artifacts:write"],
    sessionId: "api-session",
    incarnation: "api-inc",
  });
  assert.equal(api.ok, true);
  if (api.ok) assert.equal(api.actor.authorKind, "agent");
  const invalid = deriveDocActor({
    userId: "user-1",
    channel: "cli" as never,
    sessionId: "session-1",
    incarnation: "inc-1",
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.reason, "channel_invalid");
  const badSession = deriveDocActor({
    userId: "user-1",
    channel: "web",
    sessionId: "bad session",
    incarnation: "inc-1",
  });
  assert.equal(badSession.ok, false);
  if (!badSession.ok) assert.equal(badSession.reason, "session_invalid");
  const badIncarnation = deriveDocActor({
    userId: "user-1",
    channel: "web",
    sessionId: "session-1",
    incarnation: "",
  });
  assert.equal(badIncarnation.ok, false);
  if (!badIncarnation.ok) assert.equal(badIncarnation.reason, "incarnation_invalid");

  assert.deepEqual(
    findClientAuthorshipField({ operations: [{ kind: "tab_batch", tabId: "main", authorId: "forged" }] }),
    { ok: true, field: { pointer: "/operations/0/authorId", field: "authorId" } },
  );
  const forged = deriveDocActorFromPayload({
    authenticated: { userId: "user-1", channel: "mcp", scopes: ["artifacts:write"] },
    payload: { artifactId: "a1", surface: "web", authorId: "someone-else" },
  });
  assert.equal(forged.ok, false);
  if (!forged.ok) {
    assert.equal(forged.reason, "client_authorship_not_allowed");
    assert.equal(forged.pointer, "/surface");
  }
  const derived = deriveDocActorFromPayload({
    authenticated: {
      userId: "user-1",
      channel: "mcp",
      scopes: ["artifacts:write"],
      sessionId: "session-9",
      incarnation: "inc-9",
    },
    payload: { artifactId: "a1", operations: [] },
  });
  assert.equal(derived.ok, true);
  if (derived.ok) {
    assert.equal(derived.actor.authorId, "user-1");
    assert.equal(derived.actor.surface, "mcp");
    assert.equal(derived.actor.authorKind, "agent");
    assert.equal(derived.actor.sessionId, "session-9");
    assert.equal(derived.actor.incarnation, "inc-9");
  }
});

test("agent edits of protected blocks and indirect ancestor changes are rejected atomically", () => {
  const editProtected: DocTabOperation = {
    op: "replace_range",
    target: { nodeId: passwordNode },
    start: 0,
    end: 3,
    content: [{ type: "text", text: "otro" }],
  };
  const blocked = authorizeDocOperations(writeRequest(editProtected, { protectedNodes: [passwordNode] }));
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.kind, "operation_rejected");
    assert.equal(blocked.reason, "block_protected");
    assert.equal(blocked.nodeId, passwordNode);
    assert.equal(blocked.tabId, "main");
    assert.equal(blocked.opIndex, 0);
    assert.equal(blocked.pointer, "/operations/0/operations/0");
  }
  const siblingEdit: DocTabOperation = {
    op: "replace_range",
    target: { nodeId: siblingNode },
    start: 0,
    end: 4,
    content: [{ type: "text", text: "edit" }],
  };
  assert.deepEqual(authorizeDocOperations(writeRequest(siblingEdit, { protectedNodes: [passwordNode] })), {
    ok: true,
  });
  assert.deepEqual(
    authorizeDocOperations(writeRequest(editProtected, { actor: humanActor(), protectedNodes: [passwordNode] })),
    { ok: true },
  );

  const indirectCases: { name: string; operation: DocTabOperation; protectedNode: string }[] = [
    {
      name: "delete ancestor subtree",
      operation: { op: "delete_node", node: { nodeId: listNode } },
      protectedNode: childNode,
    },
    {
      name: "delete protected node",
      operation: { op: "delete_node", node: { nodeId: passwordNode } },
      protectedNode: passwordNode,
    },
    {
      name: "replace ancestor",
      operation: {
        op: "replace_node",
        node: { nodeId: listNode },
        replacement: {
          type: "bulletList" as const,
          attrs: { nodeId: listNode },
          content: [{ type: "listItem", attrs: { nodeId: itemNode }, content: [paragraph(childNode, "nuevo")] }],
        },
      },
      protectedNode: childNode,
    },
    {
      name: "set attrs on ancestor",
      operation: { op: "set_attrs", node: { nodeId: listNode }, attrs: { nodeId: listNode } },
      protectedNode: childNode,
    },
    {
      name: "move ancestor",
      operation: {
        op: "move_node",
        node: { nodeId: listNode },
        destination: { parent: "doc", index: 0 },
      },
      protectedNode: childNode,
    },
    {
      name: "move protected node",
      operation: {
        op: "move_node",
        node: { nodeId: passwordNode },
        destination: { parent: "doc", index: 3 },
      },
      protectedNode: passwordNode,
    },
    {
      name: "merge with protected neighbor",
      operation: { op: "merge_nodes", target: { nodeId: passwordNode }, direction: "next" },
      protectedNode: siblingNode,
    },
    {
      name: "split protected node",
      operation: {
        op: "split_node",
        target: { nodeId: passwordNode },
        at: { childIndex: 0, offset: 2 },
        newNodeId: nodeIdOf(99),
      },
      protectedNode: passwordNode,
    },
    {
      name: "insert into protected parent",
      operation: {
        op: "insert_nodes",
        parent: { nodeId: listNode },
        index: 1,
        nodes: [paragraph(nodeIdOf(98), "extra")],
      },
      protectedNode: listNode,
    },
    {
      name: "table row insert",
      operation: {
        op: "insert_table_row",
        table: { nodeId: tableNode },
        index: 1,
        row: {
          type: "tableRow" as const,
          attrs: { nodeId: nodeIdOf(40) },
          content: [{ type: "tableHeader", attrs: { nodeId: nodeIdOf(41) }, content: [paragraph(nodeIdOf(42), "N")] }],
        },
      },
      protectedNode: cellNode,
    },
    {
      name: "table row delete",
      operation: {
        op: "delete_table_row",
        table: { nodeId: tableNode },
        row: { nodeId: rowNode },
      },
      protectedNode: cellNode,
    },
    {
      name: "table column insert",
      operation: {
        op: "insert_table_column",
        table: { nodeId: tableNode },
        index: 1,
        column: { key: "c2", label: "C2", type: "text", formula: null },
        cells: [
          {
            type: "tableHeader" as const,
            attrs: { nodeId: nodeIdOf(43) },
            content: [paragraph(nodeIdOf(44), "C2")],
          },
        ],
      },
      protectedNode: cellNode,
    },
    {
      name: "table column move",
      operation: {
        op: "move_table_column",
        table: { nodeId: tableNode },
        columnIndex: 0,
        toIndex: 0,
      },
      protectedNode: cellNode,
    },
    {
      name: "table attrs change",
      operation: {
        op: "set_attrs",
        node: { nodeId: tableNode },
        attrs: { nodeId: tableNode, columns: [{ key: "c1", label: "C1", type: "text", formula: null }] },
      },
      protectedNode: tableNode,
    },
  ];
  for (const entry of indirectCases) {
    const result = authorizeDocOperations(writeRequest(entry.operation, { protectedNodes: [entry.protectedNode] }));
    assert.equal(result.ok, false, entry.name);
    if (!result.ok) {
      assert.equal(result.reason, "block_protected", entry.name);
      assert.equal(result.nodeId, entry.protectedNode, entry.name);
    }
    assert.equal(
      authorizeDocOperations(writeRequest(entry.operation, { protectedNodes: [entry.protectedNode] })).ok,
      false,
      entry.name,
    );
  }
  const protectedByOtherTab = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [{ tabId: "main", state: mainState, protectedNodes: [] }],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 0 },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: passwordNode }],
      },
    ],
  });
  assert.equal(protectedByOtherTab.ok, true);
});

test("cross-tab moves, copies and table edits respect source and target protections", () => {
  const moveProtected = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [
      { tabId: "main", state: mainState, protectedNodes: [passwordNode] },
      { tabId: "t2", state: otherState, protectedNodes: [] },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 0 },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: passwordNode }],
      },
    ],
  });
  assert.equal(moveProtected.ok, false);
  if (!moveProtected.ok) {
    assert.equal(moveProtected.reason, "block_protected");
    assert.equal(moveProtected.nodeId, passwordNode);
    assert.equal(moveProtected.tabId, "main");
  }
  const moveIntoProtectedTarget = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [
      { tabId: "main", state: mainState, protectedNodes: [] },
      { tabId: "t2", state: otherState, protectedNodes: [otherListNode] },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 0 },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: { nodeId: otherListNode }, index: 1 } },
        nodes: [{ nodeId: passwordNode }],
      },
    ],
  });
  assert.equal(moveIntoProtectedTarget.ok, false);
  if (!moveIntoProtectedTarget.ok) {
    assert.equal(moveIntoProtectedTarget.reason, "block_protected");
    assert.equal(moveIntoProtectedTarget.nodeId, otherListNode);
    assert.equal(moveIntoProtectedTarget.tabId, "t2");
  }
  const copyIntoProtected = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [
      { tabId: "main", state: mainState, protectedNodes: [] },
      { tabId: "t2", state: otherState, protectedNodes: [otherListNode] },
    ],
    operations: [
      {
        kind: "copy_between_tabs",
        source: { tabId: "main", baseSeq: 0, node: { nodeId: siblingNode } },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: { nodeId: otherListNode }, index: 1 } },
        idMap: { [siblingNode]: nodeIdOf(77) },
      },
    ],
  });
  assert.equal(copyIntoProtected.ok, false);
  if (!copyIntoProtected.ok) assert.equal(copyIntoProtected.nodeId, otherListNode);
  const copyFromProtected = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [
      { tabId: "main", state: mainState, protectedNodes: [passwordNode] },
      { tabId: "t2", state: otherState, protectedNodes: [] },
    ],
    operations: [
      {
        kind: "copy_between_tabs",
        source: { tabId: "main", baseSeq: 0, node: { nodeId: passwordNode } },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: "doc", index: 1 } },
        idMap: { [passwordNode]: nodeIdOf(78) },
      },
    ],
  });
  assert.equal(copyFromProtected.ok, true);
  const movedToOtherTab = authorizeDocOperations({
    actor: agentActor(),
    role: "owner",
    tabs: [
      { tabId: "main", state: mainState, protectedNodes: [] },
      { tabId: "t2", state: otherState, protectedNodes: [] },
    ],
    operations: [
      {
        kind: "move_between_tabs",
        source: { tabId: "main", baseSeq: 0 },
        target: { tabId: "t2", baseSeq: 0, destination: { parent: "doc", index: 1 } },
        nodes: [{ nodeId: passwordNode }],
      },
    ],
  });
  assert.equal(movedToOtherTab.ok, true);
});
