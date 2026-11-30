import type { ArtboardOp } from "@artiflow/domain/artboard-edits";

export const INTERIOR_WRITE_TIMEOUT_MS = 4000;

export type InteriorWriteBody = {
  readonly ops: readonly ArtboardOp[];
  readonly htmlDigest: string;
  readonly expectedSeq: number;
};

export type InteriorWriteState = { readonly seq: number; readonly htmlDigest: string };

export type InteriorWriteOutcome =
  | { readonly status: "written"; readonly seq: number; readonly htmlDigest: string; readonly applied: number | null }
  | { readonly status: "unchanged"; readonly seq: number; readonly htmlDigest: string }
  | {
      readonly status: "conflict";
      readonly reason: "stale_artboard" | "concurrent_edit";
      readonly currentSeq: number | null;
      readonly currentHtmlDigest: string | null;
    }
  | { readonly status: "rejected"; readonly reason: string }
  | { readonly status: "uncertain" }
  | { readonly status: "failed"; readonly code: string };

export type InteriorWriteTransport = {
  write: (
    frameId: string,
    body: InteriorWriteBody,
    timeoutMs: number,
  ) => Promise<{ readonly kind: "response"; readonly status: number; readonly body: unknown } | { readonly kind: "timeout" } | { readonly kind: "network" }>;
  state: (frameId: string) => Promise<InteriorWriteState | null>;
};

const DIGEST = /^[0-9a-f]{64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const interiorHtmlPath = (artifactId: string, frameId: string): string =>
  `/api/artifacts/${encodeURIComponent(artifactId)}/frames/${encodeURIComponent(frameId)}/html`;

export function parseInteriorWriteValue(raw: unknown): { seq: number; htmlDigest: string; applied: number } | null {
  if (!isRecord(raw)) return null;
  if (!whole(raw.seq) || typeof raw.htmlDigest !== "string" || !DIGEST.test(raw.htmlDigest)) return null;
  if (!whole(raw.applied)) return null;
  return { seq: raw.seq, htmlDigest: raw.htmlDigest, applied: raw.applied };
}

export function parseInteriorWriteStateValue(raw: unknown): InteriorWriteState | null {
  if (!isRecord(raw)) return null;
  if (!whole(raw.seq) || typeof raw.htmlDigest !== "string" || !DIGEST.test(raw.htmlDigest)) return null;
  return { seq: raw.seq, htmlDigest: raw.htmlDigest };
}

type WriteError = {
  readonly error: string;
  readonly currentSeq: number | null;
  readonly currentHtmlDigest: string | null;
};

const writeErrorOf = (raw: unknown): WriteError | null => {
  if (!isRecord(raw) || typeof raw.error !== "string") return null;
  return {
    error: raw.error,
    currentSeq: whole(raw.currentSeq) ? raw.currentSeq : null,
    currentHtmlDigest:
      typeof raw.currentHtmlDigest === "string" && DIGEST.test(raw.currentHtmlDigest) ? raw.currentHtmlDigest : null,
  };
};

const sent = async (
  transport: InteriorWriteTransport,
  frameId: string,
  body: InteriorWriteBody,
  timeoutMs: number,
): Promise<
  | { readonly kind: "ok"; readonly value: { seq: number; htmlDigest: string; applied: number } }
  | { readonly kind: "conflict"; readonly error: WriteError }
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "failed"; readonly code: string }
  | { readonly kind: "timeout" }
> => {
  const result = await transport.write(frameId, body, timeoutMs);
  if (result.kind === "timeout") return { kind: "timeout" };
  if (result.kind === "network") return { kind: "failed", code: "network" };
  const parsed = parseInteriorWriteValue(result.body);
  if (result.status === 200 && parsed !== null) return { kind: "ok", value: parsed };
  const error = writeErrorOf(result.body);
  if (result.status === 409 && error !== null && (error.error === "stale_artboard" || error.error === "concurrent_edit"))
    return { kind: "conflict", error };
  if (result.status === 409 || result.status === 400 || result.status === 413)
    return { kind: "rejected", reason: error?.error ?? `http_${result.status}` };
  return { kind: "failed", code: error?.error ?? `http_${result.status}` };
};

export async function sendInteriorWrite(input: {
  readonly transport: InteriorWriteTransport;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseSeq: number;
  readonly baseDigest: string;
  readonly timeoutMs?: number;
}): Promise<InteriorWriteOutcome> {
  const timeoutMs = input.timeoutMs ?? INTERIOR_WRITE_TIMEOUT_MS;
  const body: InteriorWriteBody = { ops: input.ops, htmlDigest: input.baseDigest, expectedSeq: input.baseSeq };
  const first = await sent(input.transport, input.frameId, body, timeoutMs);
  if (first.kind === "ok") return landed(first.value);
  if (first.kind === "rejected") return { status: "rejected", reason: first.reason };
  if (first.kind === "failed") return { status: "failed", code: first.code };
  if (first.kind === "timeout") {
    const state = await input.transport.state(input.frameId);
    if (state === null) return { status: "uncertain" };
    if (state.htmlDigest !== input.baseDigest)
      return { status: "written", seq: state.seq, htmlDigest: state.htmlDigest, applied: null };
    return { status: "uncertain" };
  }
  const state = await input.transport.state(input.frameId).catch(() => null);
  if (state !== null && state.htmlDigest !== input.baseDigest)
    return { status: "written", seq: state.seq, htmlDigest: state.htmlDigest, applied: null };
  return { status: "conflict", reason: first.error.error as "concurrent_edit", currentSeq: first.error.currentSeq, currentHtmlDigest: first.error.currentHtmlDigest };
}

const landed = (value: { seq: number; htmlDigest: string; applied: number }): InteriorWriteOutcome =>
  value.applied === 0
    ? { status: "unchanged", seq: value.seq, htmlDigest: value.htmlDigest }
    : { status: "written", seq: value.seq, htmlDigest: value.htmlDigest, applied: value.applied };

export async function retryInteriorWrite(input: {
  readonly transport: InteriorWriteTransport;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly baseSeq: number;
  readonly baseDigest: string;
  readonly timeoutMs?: number;
}): Promise<InteriorWriteOutcome> {
  const state = await input.transport.state(input.frameId).catch(() => null);
  if (state !== null && state.htmlDigest !== input.baseDigest)
    return { status: "written", seq: state.seq, htmlDigest: state.htmlDigest, applied: null };
  return sendInteriorWrite({
    ...input,
    baseSeq: state === null ? input.baseSeq : state.seq,
  });
}

export const interiorWriteLabelOf = (
  outcome: InteriorWriteOutcome | null,
): "Saved" | "Saving" | "Not saved" | "Conflict" => {
  if (outcome === null) return "Saved";
  if (outcome.status === "written" || outcome.status === "unchanged") return "Saved";
  if (outcome.status === "conflict") return "Conflict";
  return "Not saved";
};
