import type { Association } from "@artiflow/plugin-core/association-list";
import type { ViewerEmbedUrlResult, ViewerMetadata, ViewerMetadataResult } from "../viewer-rpc.ts";

export type { ViewerEmbedUrlResult, ViewerMetadata, ViewerMetadataResult };

export interface PanelRpcResponse<T = unknown> {
  ok: boolean;
  status: number;
  json?: T;
  text?: string;
  error?: string;
}

export interface PanelRpcOptions {
  server: "local";
  directory: string;
  timeout?: number;
}

export interface PanelRpcCall {
  <T = unknown, TInput = unknown>(
    rpcId: string,
    method: string,
    input: TInput,
    options: PanelRpcOptions,
  ): Promise<PanelRpcResponse<T>>;
}

export type OpenedInput =
  | {
      requestId: string;
      clientId?: string;
      sessionID: string;
      artifactId: string;
      phase: "opening";
    }
  | {
      requestId: string;
      clientId?: string;
      sessionID: string;
      artifactId: string;
      phase: "panel";
      panel: "visible";
    }
  | {
      requestId: string;
      clientId?: string;
      sessionID: string;
      artifactId: string;
      phase: "failed";
    };

export interface AttachedInput {
  attached: boolean;
  clientId?: string;
}

export type ConsentResult = { ok: true } | { error: string };

const RPC_ID = "artiflow.associated";

const LOAD_RETRY_SECONDS = [0.25, 0.5, 1, 2, 4];
const EMBED_URL_TIMEOUT_SECONDS = 30;
const CONSENT_TIMEOUT_SECONDS = 200;

const isUnavailable = (response: PanelRpcResponse) =>
  !response.ok &&
  response.json !== null &&
  typeof response.json === "object" &&
  "type" in response.json &&
  response.json.type === "rpc.unavailable";

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

const invalid = (what: string): never => {
  throw new Error(`Artiflow response has an invalid ${what}`);
};

const parseList = (value: unknown): readonly Association[] => {
  if (!Array.isArray(value)) return invalid("artifact list");
  return value as readonly Association[];
};

const parseConfigUrl = (value: unknown): { url: string | null } => {
  if (!isRecord(value) || !(typeof value.url === "string" || value.url === null)) return invalid("config URL");
  return { url: value.url as string | null };
};

const parseEmbedUrl = (value: unknown): ViewerEmbedUrlResult => {
  if (!isRecord(value)) return invalid("viewer embed URL");
  if (typeof value.url === "string") return { url: value.url };
  if (value.error === "login") return { error: "login" };
  if (value.error === "unavailable" && typeof value.message === "string")
    return { error: "unavailable", message: value.message };
  return invalid("viewer embed URL");
};

const parseMetadata = (value: unknown): ViewerMetadataResult => {
  if (!isRecord(value)) return invalid("viewer metadata");
  if (value.error === "login" || value.error === "missing" || value.error === "denied" || value.error === "unavailable")
    return { error: value.error };
  if (!isRecord(value.metadata)) return invalid("viewer metadata");
  const metadata = value.metadata;
  if (
    typeof metadata.artifactId !== "string" ||
    typeof metadata.revisionId !== "string" ||
    typeof metadata.revisionNumber !== "number" ||
    typeof metadata.kind !== "string" ||
    typeof metadata.sha256 !== "string" ||
    typeof metadata.sizeBytes !== "number"
  )
    return invalid("viewer metadata");
  if (metadata.title !== undefined && typeof metadata.title !== "string") return invalid("viewer metadata");
  const result: ViewerMetadata = {
    artifactId: metadata.artifactId,
    revisionId: metadata.revisionId,
    revisionNumber: metadata.revisionNumber,
    kind: metadata.kind,
    sha256: metadata.sha256,
    sizeBytes: metadata.sizeBytes,
  };
  if (typeof metadata.title === "string") result.title = metadata.title;
  return { metadata: result };
};

const parseConsent = (value: unknown): ConsentResult => {
  if (!isRecord(value)) return invalid("viewer consent");
  if (value.ok === true) return { ok: true };
  if (typeof value.error === "string") return { error: value.error };
  return invalid("viewer consent");
};

const parseAttached = (value: unknown): { attached: boolean } => {
  if (!isRecord(value) || typeof value.attached !== "boolean") return invalid("viewer attached response");
  return { attached: value.attached as boolean };
};

const parseOpened = (value: unknown): { accepted: boolean } => {
  if (!isRecord(value) || typeof value.accepted !== "boolean") return invalid("viewer opened response");
  return { accepted: value.accepted as boolean };
};

export function createPanelRpc(call: PanelRpcCall, wait: (seconds: number) => Promise<unknown>) {
  async function invoke<T>(
    directory: string,
    method: string,
    input: unknown,
    parse: (value: unknown) => T,
    retries: readonly number[] = [],
    timeout?: number,
  ): Promise<T> {
    const options: PanelRpcOptions = {
      server: "local",
      directory,
      ...(timeout === undefined ? {} : { timeout }),
    };
    let response = await call(RPC_ID, method, input, options);
    for (const seconds of retries) {
      if (!isUnavailable(response)) break;
      await wait(seconds);
      response = await call(RPC_ID, method, input, options);
    }
    if (!response.ok) {
      throw new Error(response.error || response.text || `Artiflow request failed with status ${response.status}`);
    }
    const json = response.json;
    if (json === null || typeof json !== "object" || !("output" in json)) {
      throw new Error("Artiflow response has no output");
    }
    return parse((json as { output: unknown }).output);
  }

  return {
    list(directory: string, sessionID: string): Promise<readonly Association[]> {
      return invoke(directory, "associated.list", { sessionID }, parseList, LOAD_RETRY_SECONDS);
    },
    configUrl(directory: string): Promise<{ url: string | null }> {
      return invoke(directory, "config.url", {}, parseConfigUrl, LOAD_RETRY_SECONDS);
    },
    embedUrl(directory: string, artifactId: string): Promise<ViewerEmbedUrlResult> {
      return invoke(
        directory,
        "viewer.embedUrl",
        { artifactId },
        parseEmbedUrl,
        LOAD_RETRY_SECONDS,
        EMBED_URL_TIMEOUT_SECONDS,
      );
    },
    metadata(directory: string, artifactId: string): Promise<ViewerMetadataResult> {
      return invoke(directory, "viewer.metadata", { artifactId }, parseMetadata);
    },
    consent(directory: string): Promise<ConsentResult> {
      return invoke(directory, "viewer.consent", {}, parseConsent, [], CONSENT_TIMEOUT_SECONDS);
    },
    attached(directory: string, input: AttachedInput): Promise<{ attached: boolean }> {
      return invoke(directory, "viewer.attached", input, parseAttached);
    },
    opened(directory: string, input: OpenedInput): Promise<{ accepted: boolean }> {
      return invoke(directory, "viewer.opened", input, parseOpened);
    },
  };
}

export type PanelRpc = ReturnType<typeof createPanelRpc>;
