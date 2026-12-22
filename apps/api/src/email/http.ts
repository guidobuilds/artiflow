import { sendFailure, type EmailSendFailure } from "./transport.ts";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ProviderAnswer = { status: number; body: Record<string, unknown> };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function postToProvider(
  fetcher: FetchLike,
  url: string,
  init: { headers: Record<string, string>; body: string; signal: AbortSignal },
): Promise<ProviderAnswer | EmailSendFailure> {
  try {
    const response = await fetcher(url, { method: "POST", redirect: "error", ...init });
    const body: unknown = await response.json().catch(() => null);
    if (init.signal.aborted) return sendFailure("timeout", true);
    return { status: response.status, body: isRecord(body) ? body : {} };
  } catch {
    return init.signal.aborted ? sendFailure("timeout", true) : sendFailure("connection_failed", true);
  }
}

export function isFailure(answer: ProviderAnswer | EmailSendFailure): answer is EmailSendFailure {
  return "ok" in answer;
}

export function overloadFailure(status: number): EmailSendFailure | null {
  if (status === 429) return sendFailure("rate_limited", true);
  if (status >= 500) return sendFailure("rejected", true);
  return null;
}
