export type DocProtectionInput = {
  tabId: string;
  add?: readonly string[];
  remove?: readonly string[];
  expectedSeq?: number;
};

export type DocProtectionValue = {
  ok: true;
  artifactId: string;
  tabId: string;
  seq: number;
  protectedNodes: string[];
};

export type DocProtectionFailure = {
  ok: false;
  status: number;
  error: string;
  currentSeq?: number;
  nodeId?: string;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};

export type DocProtectionResult = DocProtectionValue | DocProtectionFailure;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export async function saveDocProtection(artifactId: string, input: DocProtectionInput): Promise<DocProtectionResult> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/protection`, {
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

export type DocImageUploadResult =
  { ok: true; sha256: string; contentType: string } | { ok: false; status: number; error: string };

export async function uploadDocImageAsset(artifactId: string, file: File): Promise<DocImageUploadResult> {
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

export type DocHistoryActor = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocHistoryEntry =
  | {
      type: "version";
      versionId: string;
      kind: "automatic" | "named";
      action: "edit" | "restore" | "named" | "published";
      name: string | null;
      formatVersion: 1 | 2;
      revisionNumber?: number;
      createdAt: string;
      actor: DocHistoryActor | null;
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
      actor: DocHistoryActor;
    };

export type DocHistoryList = {
  ok: true;
  artifactId: string;
  entries: DocHistoryEntry[];
  total: number;
};

export type DocHistoryFailure = { ok: false; status: number; error: string; message?: string };

export type DocNamedVersion = {
  ok: true;
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: string;
  tabs: { tabId: string; seq: number }[];
};

export type DocPublishedTab = {
  tabId: string;
  revisionId: string;
  revisionNumber: number;
  seqFrom: number;
  seqTo: number;
};

export type DocPublishOutcome =
  | {
      ok: true;
      artifactId: string;
      tabId: string;
      revisionId: string;
      revisionNumber: number;
      seqFrom: number;
      seqTo: number;
    }
  | DocHistoryFailure;

export type DocSnapshotOutcome =
  | { ok: true; artifactId: string; tabs: DocPublishedTab[]; pinnedRevisions: Record<string, string> }
  | DocHistoryFailure;

const publishedTabOf = (raw: unknown): DocPublishedTab | null => {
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

export async function publishDocTab(artifactId: string, tabId: string): Promise<DocPublishOutcome> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/publish`, {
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

export async function snapshotDocPinnedVersion(
  artifactId: string,
  input: { tabs: readonly string[]; versionId?: string | null },
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<DocSnapshotOutcome> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/snapshots`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json", origin: window.location.origin },
      body: JSON.stringify({
        tabs: [...input.tabs],
        ...(input.versionId === undefined || input.versionId === null ? {} : { versionId: input.versionId }),
      }),
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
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
    tabs: tabs.filter((tab): tab is DocPublishedTab => tab !== null),
    pinnedRevisions,
  };
}

export type DocRestoreResult = {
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

const parseHistoryEntry = (raw: unknown): DocHistoryEntry | null => {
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

const parseHistoryActor = (raw: unknown): DocHistoryActor | null => {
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
    surface: raw.surface as DocHistoryActor["surface"],
    authorName: typeof raw.authorName === "string" ? raw.authorName : null,
  };
};

const failureOf = async (response: Response): Promise<DocHistoryFailure> => {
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

export async function listDocHistory(artifactId: string): Promise<DocHistoryList | DocHistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/history`, {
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
  const entries = payload.entries.map(parseHistoryEntry).filter((entry): entry is DocHistoryEntry => entry !== null);
  return {
    ok: true,
    artifactId: payload.artifactId,
    entries,
    total: typeof payload.total === "number" ? payload.total : entries.length,
  };
}

export async function createDocNamedVersion(
  artifactId: string,
  name: string,
): Promise<DocNamedVersion | DocHistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/versions`, {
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

export async function restoreDocVersion(
  artifactId: string,
  input: {
    versionId: string;
    scope: "document" | "tab" | "section" | "block" | "cell";
    tabId?: string;
    nodeId?: string;
    expectedSeq?: number;
    idempotencyKey?: string;
  },
): Promise<DocRestoreResult | DocHistoryFailure> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/document/restore`, {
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
    scope: payload.scope as DocRestoreResult["scope"],
    tabId: payload.tabId,
    ...(typeof payload.nodeId === "string" ? { nodeId: payload.nodeId } : {}),
    requestKey: payload.requestKey,
    replayed: payload.replayed,
    tabs,
    affectedTabIds: payload.affectedTabIds.filter((entry): entry is string => typeof entry === "string"),
    documentDigest: payload.documentDigest,
  };
}
