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
