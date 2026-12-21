export type DocV2ProtectionInput = {
  tabId: string;
  add?: readonly string[];
  remove?: readonly string[];
  expectedSeq?: number;
};

export type DocV2ProtectionValue = {
  ok: true;
  artifactId: string;
  tabId: string;
  seq: number;
  protectedNodes: string[];
};

export type DocV2ProtectionFailure = {
  ok: false;
  status: number;
  error: string;
  currentSeq?: number;
  nodeId?: string;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

export type DocV2ProtectionResult = DocV2ProtectionValue | DocV2ProtectionFailure;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export async function saveDocV2Protection(
  artifactId: string,
  input: DocV2ProtectionInput,
): Promise<DocV2ProtectionResult> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/protection`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: typeof body.error === "string" ? body.error : "protection_failed",
      ...(typeof body.currentSeq === "number" ? { currentSeq: body.currentSeq } : {}),
      ...(typeof body.nodeId === "string" ? { nodeId: body.nodeId } : {}),
      ...(typeof body.expectedFormatVersion === "number" ? { expectedFormatVersion: body.expectedFormatVersion } : {}),
      ...(typeof body.actualFormatVersion === "number" ? { actualFormatVersion: body.actualFormatVersion } : {}),
    };
  }
  if (
    body.ok !== true ||
    typeof body.artifactId !== "string" ||
    typeof body.tabId !== "string" ||
    typeof body.seq !== "number" ||
    !Array.isArray(body.protectedNodes)
  ) {
    return { ok: false, status: response.status, error: "unreadable_answer" };
  }
  return {
    ok: true,
    artifactId: body.artifactId,
    tabId: body.tabId,
    seq: body.seq,
    protectedNodes: body.protectedNodes.filter((entry): entry is string => typeof entry === "string"),
  };
}

export type DocV2ImageUploadResult =
  { ok: true; sha256: string; contentType: string } | { ok: false; status: number; error: string };

export async function uploadDocV2ImageAsset(artifactId: string, file: File): Promise<DocV2ImageUploadResult> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/assets`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": file.type, accept: "application/json", origin: window.location.origin },
      body: await file.arrayBuffer(),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: typeof body.error === "string" ? body.error : "upload_failed",
    };
  }
  if (typeof body.id !== "string" || !/^[0-9a-f]{64}$/.test(body.id)) {
    return { ok: false, status: response.status, error: "unreadable_answer" };
  }
  return {
    ok: true,
    sha256: body.id,
    contentType: typeof body.contentType === "string" ? body.contentType : file.type,
  };
}

export type DocV2HistoryActor = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocV2HistoryEntry =
  | {
      type: "version";
      versionId: string;
      kind: "automatic" | "named";
      action: "edit" | "restore" | "named" | "published";
      name: string | null;
      formatVersion: 1 | 2;
      revisionNumber?: number;
      createdAt: string;
      actor: DocV2HistoryActor | null;
      tabs: { tabId: string; seq: number }[];
      restoredFromVersionId: string | null;
    }
  | {
      type: "protection";
      id: string;
      tabId: string;
      nodeId: string;
      action: "protect" | "unprotect";
      createdAt: string;
      actor: DocV2HistoryActor;
    };

export type DocV2HistoryList = {
  ok: true;
  artifactId: string;
  entries: DocV2HistoryEntry[];
  total: number;
};

export type DocV2HistoryFailure = { ok: false; status: number; error: string; message?: string };

export type DocV2NamedVersion = {
  ok: true;
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: string;
  tabs: { tabId: string; seq: number }[];
};

export type DocV2PublishedTab = {
  tabId: string;
  revisionId: string;
  revisionNumber: number;
  seqFrom: number;
  seqTo: number;
};

export type DocV2PublishOutcome =
  | {
      ok: true;
      artifactId: string;
      tabId: string;
      revisionId: string;
      revisionNumber: number;
      seqFrom: number;
      seqTo: number;
    }
  | DocV2HistoryFailure;

export type DocV2SnapshotOutcome =
  | { ok: true; artifactId: string; tabs: DocV2PublishedTab[]; pinnedRevisions: Record<string, string> }
  | DocV2HistoryFailure;

const publishedTabOf = (raw: unknown): DocV2PublishedTab | null => {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.tabId !== "string" ||
    typeof raw.revisionId !== "string" ||
    typeof raw.revisionNumber !== "number" ||
    typeof raw.seqFrom !== "number" ||
    typeof raw.seqTo !== "number"
  )
    return null;
  return {
    tabId: raw.tabId,
    revisionId: raw.revisionId,
    revisionNumber: raw.revisionNumber,
    seqFrom: raw.seqFrom,
    seqTo: raw.seqTo,
  };
};

export async function publishDocV2Tab(artifactId: string, tabId: string): Promise<DocV2PublishOutcome> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/publish`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify({ tabId }),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  if (!response.ok) return failureOf(response);
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  if (!isRecord(payload) || typeof payload.artifactId !== "string" || typeof payload.tabId !== "string")
    return { ok: false, status: response.status, error: "unreadable_answer" };
  if (
    typeof payload.revisionId !== "string" ||
    typeof payload.revisionNumber !== "number" ||
    typeof payload.seqFrom !== "number" ||
    typeof payload.seqTo !== "number"
  )
    return { ok: false, status: response.status, error: "unreadable_answer" };
  return {
    ok: true,
    artifactId: payload.artifactId,
    tabId: payload.tabId,
    revisionId: payload.revisionId,
    revisionNumber: payload.revisionNumber,
    seqFrom: payload.seqFrom,
    seqTo: payload.seqTo,
  };
}

export async function snapshotDocV2PinnedVersion(
  artifactId: string,
  input: { tabs: readonly string[]; versionId?: string | null },
): Promise<DocV2SnapshotOutcome> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/snapshots`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify({
        tabs: [...input.tabs],
        ...(input.versionId === undefined || input.versionId === null ? {} : { versionId: input.versionId }),
      }),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  if (!response.ok) return failureOf(response);
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  if (!isRecord(payload) || typeof payload.artifactId !== "string" || !Array.isArray(payload.tabs))
    return { ok: false, status: response.status, error: "unreadable_answer" };
  const tabs = payload.tabs.map(publishedTabOf);
  if (tabs.some((tab) => tab === null) || !isRecord(payload.pinnedRevisions))
    return { ok: false, status: response.status, error: "unreadable_answer" };
  const pinnedRevisions: Record<string, string> = {};
  for (const [tabId, revisionId] of Object.entries(payload.pinnedRevisions)) {
    if (typeof revisionId === "string") pinnedRevisions[tabId] = revisionId;
  }
  return {
    ok: true,
    artifactId: payload.artifactId,
    tabs: tabs.filter((tab): tab is DocV2PublishedTab => tab !== null),
    pinnedRevisions,
  };
}

export type DocV2RestoreResult = {
  ok: true;
  artifactId: string;
  versionId: string;
  restoredFromVersionId: string;
  scope: "document" | "tab" | "section" | "block" | "cell";
  tabId: string;
  nodeId?: string;
  requestKey: string;
  replayed: boolean;
  tabs: { tabId: string; seq: number; digest: string }[];
  affectedTabIds: string[];
  documentDigest: string;
};

const parseHistoryEntry = (raw: unknown): DocV2HistoryEntry | null => {
  if (!isRecord(raw)) return null;
  if (raw.type === "version") {
    if (
      typeof raw.versionId !== "string" ||
      (raw.kind !== "automatic" && raw.kind !== "named") ||
      typeof raw.action !== "string" ||
      (raw.name !== null && typeof raw.name !== "string") ||
      typeof raw.createdAt !== "string" ||
      !Array.isArray(raw.tabs)
    )
      return null;
    const actor = parseHistoryActor(raw.actor);
    const tabs = raw.tabs.filter(
      (tab): tab is { tabId: string; seq: number } =>
        isRecord(tab) && typeof tab.tabId === "string" && typeof tab.seq === "number",
    );
    return {
      type: "version",
      versionId: raw.versionId,
      kind: raw.kind,
      action: raw.action as "edit" | "restore" | "named" | "published",
      name: typeof raw.name === "string" ? raw.name : null,
      formatVersion: raw.formatVersion === 1 ? 1 : 2,
      ...(typeof raw.revisionNumber === "number" ? { revisionNumber: raw.revisionNumber } : {}),
      createdAt: raw.createdAt,
      actor,
      tabs,
      restoredFromVersionId: typeof raw.restoredFromVersionId === "string" ? raw.restoredFromVersionId : null,
    };
  }
  if (raw.type === "protection") {
    const actor = parseHistoryActor(raw.actor);
    if (
      typeof raw.id !== "string" ||
      typeof raw.tabId !== "string" ||
      typeof raw.nodeId !== "string" ||
      (raw.action !== "protect" && raw.action !== "unprotect") ||
      typeof raw.createdAt !== "string" ||
      actor === null
    )
      return null;
    return {
      type: "protection",
      id: raw.id,
      tabId: raw.tabId,
      nodeId: raw.nodeId,
      action: raw.action,
      createdAt: raw.createdAt,
      actor,
    };
  }
  return null;
};

const parseHistoryActor = (raw: unknown): DocV2HistoryActor | null => {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.authorId !== "string" ||
    (raw.authorKind !== "person" && raw.authorKind !== "agent") ||
    typeof raw.surface !== "string"
  )
    return null;
  return {
    authorId: raw.authorId,
    authorKind: raw.authorKind,
    surface: raw.surface as DocV2HistoryActor["surface"],
    authorName: typeof raw.authorName === "string" ? raw.authorName : null,
  };
};

const failureOf = async (response: Response): Promise<DocV2HistoryFailure> => {
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  return {
    ok: false,
    status: response.status,
    error: typeof body.error === "string" ? body.error : "history_failed",
    ...(typeof body.message === "string" ? { message: body.message } : {}),
  };
};

export async function listDocV2History(artifactId: string): Promise<DocV2HistoryList | DocV2HistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/history`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  if (!response.ok) return failureOf(response);
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  if (!isRecord(payload) || typeof payload.artifactId !== "string" || !Array.isArray(payload.entries))
    return { ok: false, status: response.status, error: "unreadable_answer" };
  const entries = payload.entries.map(parseHistoryEntry).filter((entry): entry is DocV2HistoryEntry => entry !== null);
  return {
    ok: true,
    artifactId: payload.artifactId,
    entries,
    total: typeof payload.total === "number" ? payload.total : entries.length,
  };
}

export async function createDocV2NamedVersion(
  artifactId: string,
  name: string,
): Promise<DocV2NamedVersion | DocV2HistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/versions`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify({ name }),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  if (!response.ok) return failureOf(response);
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  if (
    !isRecord(payload) ||
    typeof payload.artifactId !== "string" ||
    typeof payload.versionId !== "string" ||
    typeof payload.name !== "string" ||
    typeof payload.createdAt !== "string" ||
    !Array.isArray(payload.tabs)
  )
    return { ok: false, status: response.status, error: "unreadable_answer" };
  const tabs = payload.tabs.filter(
    (tab): tab is { tabId: string; seq: number } =>
      isRecord(tab) && typeof tab.tabId === "string" && typeof tab.seq === "number",
  );
  return {
    ok: true,
    artifactId: payload.artifactId,
    versionId: payload.versionId,
    name: payload.name,
    createdAt: payload.createdAt,
    tabs,
  };
}

export async function restoreDocV2Version(
  artifactId: string,
  input: {
    versionId: string;
    scope: "document" | "tab" | "section" | "block" | "cell";
    tabId?: string;
    nodeId?: string;
    expectedSeq?: number;
    idempotencyKey?: string;
  },
): Promise<DocV2RestoreResult | DocV2HistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/restore`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
  if (!response.ok) return failureOf(response);
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  if (
    !isRecord(payload) ||
    typeof payload.artifactId !== "string" ||
    typeof payload.versionId !== "string" ||
    typeof payload.restoredFromVersionId !== "string" ||
    typeof payload.scope !== "string" ||
    typeof payload.tabId !== "string" ||
    typeof payload.requestKey !== "string" ||
    typeof payload.replayed !== "boolean" ||
    !Array.isArray(payload.tabs) ||
    !Array.isArray(payload.affectedTabIds) ||
    typeof payload.documentDigest !== "string"
  )
    return { ok: false, status: response.status, error: "unreadable_answer" };
  const tabs = payload.tabs.filter(
    (tab): tab is { tabId: string; seq: number; digest: string } =>
      isRecord(tab) && typeof tab.tabId === "string" && typeof tab.seq === "number" && typeof tab.digest === "string",
  );
  return {
    ok: true,
    artifactId: payload.artifactId,
    versionId: payload.versionId,
    restoredFromVersionId: payload.restoredFromVersionId,
    scope: payload.scope as DocV2RestoreResult["scope"],
    tabId: payload.tabId,
    ...(typeof payload.nodeId === "string" ? { nodeId: payload.nodeId } : {}),
    requestKey: payload.requestKey,
    replayed: payload.replayed,
    tabs,
    affectedTabIds: payload.affectedTabIds.filter((entry): entry is string => typeof entry === "string"),
    documentDigest: payload.documentDigest,
  };
}
