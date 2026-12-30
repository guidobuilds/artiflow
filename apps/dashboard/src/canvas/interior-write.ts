import type { ArtboardOp } from "@artiflow/domain/artboard-edits";

export const INTERIOR_WRITE_TIMEOUT_MS = 4000;

export type InteriorWriteStatus = "idle" | "saving" | "saved" | "conflict" | "error";

export type InteriorSettled = {
  readonly status: InteriorWriteStatus;
  readonly code: string | null;
  readonly saved: boolean;
};

export const interiorSettledOf = (outcome: InteriorWriteOutcome): InteriorSettled => {
  if (outcome.status === "written" || outcome.status === "unchanged")
    return { status: "saved", code: null, saved: true };
  if (outcome.status === "conflict") return { status: "conflict", code: outcome.reason, saved: false };
  if (outcome.status === "rejected") return { status: "error", code: outcome.reason, saved: false };
  if (outcome.status === "unconfirmed") return { status: "error", code: "unconfirmed", saved: false };
  return { status: "error", code: outcome.code, saved: false };
};

export const interiorWriteNoticeOf = (code: string | null): string => {
  if (code === "network")
    return "No connection. The artboard edit is kept in this editor and is not saved; retry when the connection is back.";
  if (code === "unconfirmed")
    return "The artboard edit was not confirmed and cannot be attributed to this editor. Reload from the server before editing this artboard again.";
  if (code !== null)
    return `The server refused this artboard edit (${code}). Nothing was overwritten; retry, or reload to check the server version.`;
  return "The artboard edit was not saved. Your change is still on screen; retry, or reload to check the server version.";
};

export const interiorNamedNoticeOf = (name: string | null, notice: string): string =>
  name === null ? notice : `${name}: ${notice}`;

export const interiorWriteRefusalTextOf = (label: string, savedText: string, reason: string): string =>
  reason === "conflict"
    ? `${label} was not saved. Someone changed it.`
    : `${label} was not saved. The saved value is ${savedText}.`;

export type InteriorWriteBody = {
  readonly ops: readonly ArtboardOp[];
  readonly htmlDigest: string;
  readonly expectedSeq: number;
  readonly opId: string;
};

export type InteriorWriteState = {
  readonly seq: number;
  readonly htmlDigest: string;
  readonly opSeq: number | null;
  readonly opHtmlDigest: string | null;
  readonly opApplied: boolean | null;
  readonly removed?: unknown;
};

export type InteriorWriteOutcome =
  | {
      readonly status: "written";
      readonly seq: number;
      readonly htmlDigest: string;
      readonly applied: number | null;
      readonly removed?: unknown;
    }
  | { readonly status: "unchanged"; readonly seq: number; readonly htmlDigest: string; readonly removed?: unknown }
  | {
      readonly status: "conflict";
      readonly reason: "stale_artboard" | "concurrent_edit";
      readonly currentSeq: number | null;
      readonly currentHtmlDigest: string | null;
    }
  | { readonly status: "rejected"; readonly reason: string }
  | { readonly status: "unconfirmed"; readonly htmlDigest: string | null }
  | { readonly status: "failed"; readonly code: string };

export type TransportResult =
  | { readonly kind: "response"; readonly status: number; readonly body: unknown }
  | { readonly kind: "timeout" }
  | { readonly kind: "network" };

export type InteriorWriteTransport = {
  write: (frameId: string, body: InteriorWriteBody, timeoutMs: number) => Promise<TransportResult>;
  state: (frameId: string, opId: string, timeoutMs: number) => Promise<InteriorWriteState | null>;
};

const DIGEST = /^[0-9a-f]{64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const interiorHtmlPath = (artifactId: string, frameId: string, opId?: string): string => {
  const base = `/api/artifacts/${encodeURIComponent(artifactId)}/frames/${encodeURIComponent(frameId)}/html`;
  return opId === undefined ? base : `${base}?opId=${encodeURIComponent(opId)}`;
};

export function parseInteriorWriteValue(
  raw: unknown,
): { seq: number; htmlDigest: string; applied: number; removed?: unknown } | null {
  if (!isRecord(raw)) return null;
  if (!whole(raw.seq) || typeof raw.htmlDigest !== "string" || !DIGEST.test(raw.htmlDigest)) return null;
  if (!whole(raw.applied)) return null;
  return {
    seq: raw.seq,
    htmlDigest: raw.htmlDigest,
    applied: raw.applied,
    ...("removed" in raw ? { removed: raw.removed } : {}),
  };
}

export function parseInteriorWriteStateValue(raw: unknown): InteriorWriteState | null {
  if (!isRecord(raw)) return null;
  if (!whole(raw.seq) || typeof raw.htmlDigest !== "string" || !DIGEST.test(raw.htmlDigest)) return null;
  return {
    seq: raw.seq,
    htmlDigest: raw.htmlDigest,
    opSeq: whole(raw.opSeq) ? raw.opSeq : null,
    opHtmlDigest: typeof raw.opHtmlDigest === "string" && DIGEST.test(raw.opHtmlDigest) ? raw.opHtmlDigest : null,
    opApplied: raw.opApplied === true ? true : raw.opApplied === false ? false : null,
    ...("removed" in raw ? { removed: raw.removed } : {}),
  };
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

const landed = (value: {
  seq: number;
  htmlDigest: string;
  applied: number;
  removed?: unknown;
}): InteriorWriteOutcome =>
  value.applied === 0
    ? {
        status: "unchanged",
        seq: value.seq,
        htmlDigest: value.htmlDigest,
        ...("removed" in value ? { removed: value.removed } : {}),
      }
    : {
        status: "written",
        seq: value.seq,
        htmlDigest: value.htmlDigest,
        applied: value.applied,
        ...("removed" in value ? { removed: value.removed } : {}),
      };

type Sent =
  | {
      readonly kind: "ok";
      readonly value: { seq: number; htmlDigest: string; applied: number; removed?: unknown };
    }
  | { readonly kind: "conflict"; readonly error: WriteError }
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "failed"; readonly code: string }
  | { readonly kind: "timeout" };

const sent = async (
  transport: InteriorWriteTransport,
  frameId: string,
  body: InteriorWriteBody,
  timeoutMs: number,
): Promise<Sent> => {
  const result = await transport.write(frameId, body, timeoutMs);
  if (result.kind === "timeout") return { kind: "timeout" };
  if (result.kind === "network") return { kind: "failed", code: "network" };
  const parsed = parseInteriorWriteValue(result.body);
  if (result.status === 200 && parsed !== null) return { kind: "ok", value: parsed };
  const error = writeErrorOf(result.body);
  if (
    result.status === 409 &&
    error !== null &&
    (error.error === "stale_artboard" || error.error === "concurrent_edit")
  )
    return { kind: "conflict", error };
  if (result.status === 409 || result.status === 400 || result.status === 413)
    return {
      kind: "rejected",
      reason:
        isRecord(result.body) && typeof result.body.reason === "string"
          ? result.body.reason
          : (error?.error ?? `http_${result.status}`),
    };
  return { kind: "failed", code: error?.error ?? `http_${result.status}` };
};

export const appliedReceiptOutcome = (receipt: InteriorWriteState | null): InteriorWriteOutcome | null => {
  if (receipt?.opApplied !== true) return null;
  if (receipt.opSeq === null || receipt.opHtmlDigest === null)
    return { status: "unconfirmed", htmlDigest: receipt.opHtmlDigest };
  return {
    status: "written",
    seq: receipt.opSeq,
    htmlDigest: receipt.opHtmlDigest,
    applied: null,
    ...("removed" in receipt ? { removed: receipt.removed } : {}),
  };
};

export async function sendInteriorWrite(input: {
  readonly transport: InteriorWriteTransport;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly opId: string;
  readonly baseSeq: number;
  readonly baseDigest: string;
  readonly timeoutMs?: number;
}): Promise<InteriorWriteOutcome> {
  const timeoutMs = input.timeoutMs ?? INTERIOR_WRITE_TIMEOUT_MS;
  const body: InteriorWriteBody = {
    ops: input.ops,
    htmlDigest: input.baseDigest,
    expectedSeq: input.baseSeq,
    opId: input.opId,
  };
  const first = await sent(input.transport, input.frameId, body, timeoutMs);
  if (first.kind === "ok") return landed(first.value);
  if (first.kind === "rejected") return { status: "rejected", reason: first.reason };
  if (first.kind === "failed") return { status: "failed", code: first.code };
  const receipt = await input.transport.state(input.frameId, input.opId, timeoutMs);
  const applied = appliedReceiptOutcome(receipt);
  if (applied !== null) return applied;
  if (first.kind === "conflict") {
    if (first.error.error === "stale_artboard")
      return {
        status: "conflict",
        reason: "stale_artboard",
        currentSeq: first.error.currentSeq,
        currentHtmlDigest: first.error.currentHtmlDigest,
      };
    if (receipt === null || receipt.htmlDigest !== input.baseDigest)
      return {
        status: "conflict",
        reason: first.error.error as "concurrent_edit",
        currentSeq: receipt?.seq ?? first.error.currentSeq,
        currentHtmlDigest: receipt?.htmlDigest ?? first.error.currentHtmlDigest,
      };
    const retried = await sent(input.transport, input.frameId, { ...body, expectedSeq: receipt.seq }, timeoutMs);
    if (retried.kind === "ok") return landed(retried.value);
    if (retried.kind === "rejected") return { status: "rejected", reason: retried.reason };
    if (retried.kind === "conflict")
      return {
        status: "conflict",
        reason: retried.error.error as "stale_artboard" | "concurrent_edit",
        currentSeq: retried.error.currentSeq,
        currentHtmlDigest: retried.error.currentHtmlDigest,
      };
    const finalReceipt = await input.transport.state(input.frameId, input.opId, timeoutMs);
    const finalApplied = appliedReceiptOutcome(finalReceipt);
    if (finalApplied !== null) return finalApplied;
    return { status: "unconfirmed", htmlDigest: finalReceipt?.htmlDigest ?? null };
  }
  const resend = await sent(input.transport, input.frameId, body, timeoutMs);
  if (resend.kind === "ok") return landed(resend.value);
  if (resend.kind === "rejected") return { status: "rejected", reason: resend.reason };
  if (resend.kind === "failed") return { status: "failed", code: resend.code };
  if (resend.kind === "conflict")
    return {
      status: "conflict",
      reason: resend.error.error as "stale_artboard" | "concurrent_edit",
      currentSeq: resend.error.currentSeq,
      currentHtmlDigest: resend.error.currentHtmlDigest,
    };
  const second = await input.transport.state(input.frameId, input.opId, timeoutMs);
  const secondApplied = appliedReceiptOutcome(second);
  if (secondApplied !== null) return secondApplied;
  return { status: "unconfirmed", htmlDigest: second?.htmlDigest ?? null };
}

export async function retryInteriorWrite(input: {
  readonly transport: InteriorWriteTransport;
  readonly frameId: string;
  readonly ops: readonly ArtboardOp[];
  readonly opId: string;
  readonly baseSeq: number;
  readonly baseDigest: string;
  readonly timeoutMs?: number;
}): Promise<InteriorWriteOutcome> {
  const timeoutMs = input.timeoutMs ?? INTERIOR_WRITE_TIMEOUT_MS;
  const receipt = await input.transport.state(input.frameId, input.opId, timeoutMs);
  const applied = appliedReceiptOutcome(receipt);
  if (applied !== null) return applied;
  return sendInteriorWrite({ ...input, baseSeq: receipt?.seq ?? input.baseSeq });
}
