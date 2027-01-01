import type { Association } from "@artiflow/plugin-core/association-list";

export interface PanelRpcResponse<T = unknown> {
  ok: boolean;
  status: number;
  json?: T;
  text?: string;
  error?: string;
}

export interface PanelRpcCall {
  <T = unknown, TInput = unknown>(
    rpcId: string,
    method: string,
    input: TInput,
    options: { server: "local"; directory: string },
  ): Promise<PanelRpcResponse<T>>;
}

export interface OpenedInput {
  requestId: string;
  clientId?: string;
  sessionID: string;
  artifactId: string;
  phase: "opening";
}

const RPC_ID = "artiflow.associated";

const LOAD_RETRY_SECONDS = [0.25, 0.5, 1, 2, 4];

const isUnavailable = (response: PanelRpcResponse) =>
  !response.ok &&
  response.json !== null &&
  typeof response.json === "object" &&
  "type" in response.json &&
  response.json.type === "rpc.unavailable";

export function createPanelRpc(call: PanelRpcCall, wait: (seconds: number) => Promise<unknown>) {
  async function invoke<T>(
    directory: string,
    method: string,
    input: unknown,
    retries: readonly number[] = [],
  ): Promise<T> {
    let response = await call(RPC_ID, method, input, { server: "local", directory });
    for (const seconds of retries) {
      if (!isUnavailable(response)) break;
      await wait(seconds);
      response = await call(RPC_ID, method, input, { server: "local", directory });
    }
    if (!response.ok) {
      throw new Error(response.error || response.text || `Artiflow request failed with status ${response.status}`);
    }
    const json = response.json;
    if (json === null || typeof json !== "object" || !("output" in json)) {
      throw new Error("Artiflow response has no output");
    }
    return (json as { output: T }).output;
  }

  return {
    list(directory: string, sessionID: string): Promise<readonly Association[]> {
      return invoke<readonly Association[]>(directory, "associated.list", { sessionID }, LOAD_RETRY_SECONDS);
    },
    configUrl(directory: string): Promise<{ url: string | null }> {
      return invoke<{ url: string | null }>(directory, "config.url", {}, LOAD_RETRY_SECONDS);
    },
    opened(directory: string, input: OpenedInput): Promise<{ accepted: boolean }> {
      return invoke<{ accepted: boolean }>(directory, "viewer.opened", input);
    },
  };
}

export type PanelRpc = ReturnType<typeof createPanelRpc>;
