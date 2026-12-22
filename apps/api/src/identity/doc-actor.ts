import { randomUUID } from "node:crypto";

import type { McpClaims } from "@artiflow/mcp-server/claims";
import {
  deriveDocAuthorKind,
  docAuthorLabel,
  docSurfaceLabel,
  type DocPermissionSurface,
} from "@artiflow/domain/doc-permissions";

import type { DocActor } from "../application/documents/doc-persistence.ts";

export const DOC_CHANNELS = ["web", "mcp", "plugin", "api"] as const;
export type DocChannel = (typeof DOC_CHANNELS)[number];

const CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

const CLIENT_AUTHORSHIP_KEYS = new Set([
  "author",
  "authorId",
  "authorKind",
  "surface",
  "sessionId",
  "incarnation",
  "clientAuthor",
  "actor",
]);

export type DocIdentityFailure = {
  ok: false;
  kind: "unauthorized" | "validation";
  reason:
    | "user_required"
    | "channel_invalid"
    | "session_invalid"
    | "incarnation_invalid"
    | "client_authorship_not_allowed"
    | "payload_depth_exceeded";
  pointer?: string;
};

export type DocIdentityResult = { ok: true; actor: DocActor } | DocIdentityFailure;

const isChannel = (value: unknown): value is DocChannel =>
  typeof value === "string" && (DOC_CHANNELS as readonly string[]).includes(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pointerOf = (base: string, key: string | number): string =>
  `${base}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

export const DOC_AUTHORSHIP_SCAN_MAX_DEPTH = 64;

export type ClientAuthorshipScanResult =
  | { ok: true; field: { pointer: string; field: string } | null }
  | { ok: false; kind: "validation"; reason: "payload_depth_exceeded"; pointer: string; maxDepth: number };

type ScanVisit =
  | { found: { pointer: string; field: string }; depthFailure: false }
  | { found: null; depthFailure: false }
  | { found: null; depthFailure: true; pointer: string };

export const scanClientAuthorshipField = (payload: unknown): ClientAuthorshipScanResult => {
  const seen = new WeakSet<object>();
  const visit = (value: unknown, pointer: string, depth: number): ScanVisit => {
    if (depth > DOC_AUTHORSHIP_SCAN_MAX_DEPTH)
      return { found: null, depthFailure: true, pointer: pointer.slice(0, 512) };
    if (Array.isArray(value)) {
      if (seen.has(value)) return { found: null, depthFailure: false };
      seen.add(value);
      for (let index = 0; index < value.length; index += 1) {
        const result = visit(value[index], pointerOf(pointer, index), depth + 1);
        if (result.found !== null || result.depthFailure) return result;
      }
      return { found: null, depthFailure: false };
    }
    if (!isRecord(value)) return { found: null, depthFailure: false };
    if (seen.has(value)) return { found: null, depthFailure: false };
    seen.add(value);
    const keys = Object.keys(value);
    for (const key of keys) {
      if (CLIENT_AUTHORSHIP_KEYS.has(key))
        return { found: { pointer: pointerOf(pointer, key), field: key }, depthFailure: false };
    }
    for (const key of keys) {
      const result = visit(value[key], pointerOf(pointer, key), depth + 1);
      if (result.found !== null || result.depthFailure) return result;
    }
    return { found: null, depthFailure: false };
  };
  const root = visit(payload, "", 0);
  if (root.depthFailure)
    return {
      ok: false,
      kind: "validation",
      reason: "payload_depth_exceeded",
      pointer: root.pointer,
      maxDepth: DOC_AUTHORSHIP_SCAN_MAX_DEPTH,
    };
  return { ok: true, field: root.found };
};

export const findClientAuthorshipField = (payload: unknown): ClientAuthorshipScanResult =>
  scanClientAuthorshipField(payload);

const validateIdentity = (input: {
  userId: unknown;
  channel: unknown;
  sessionId: unknown;
  incarnation: unknown;
}): DocIdentityFailure | null => {
  if (typeof input.userId !== "string" || input.userId.length === 0 || input.userId.length > 200)
    return { ok: false, kind: "unauthorized", reason: "user_required" };
  if (!isChannel(input.channel)) return { ok: false, kind: "validation", reason: "channel_invalid" };
  if (typeof input.sessionId !== "string" || !CONTEXT_PATTERN.test(input.sessionId))
    return { ok: false, kind: "validation", reason: "session_invalid" };
  if (typeof input.incarnation !== "string" || !CONTEXT_PATTERN.test(input.incarnation))
    return { ok: false, kind: "validation", reason: "incarnation_invalid" };
  return null;
};

export const deriveDocActor = (input: {
  userId: string;
  channel: DocChannel;
  sessionId?: string;
  incarnation?: string;
  scopes?: readonly string[];
}): DocIdentityResult => {
  const sessionId = input.sessionId ?? `doc2-session-${randomUUID()}`;
  const incarnation = input.incarnation ?? `doc2-incarnation-${randomUUID()}`;
  const failure = validateIdentity({
    userId: input.userId,
    channel: input.channel,
    sessionId,
    incarnation,
  });
  if (failure !== null) return failure;
  const surface = input.channel as DocPermissionSurface;
  const actor: DocActor = {
    authorId: input.userId,
    authorKind: deriveDocAuthorKind(surface),
    surface,
    sessionId,
    incarnation,
    ...(input.scopes === undefined ? {} : { scopes: [...input.scopes] }),
  };
  return { ok: true, actor };
};

export const deriveWebDocActor = (input: {
  userId: string;
  sessionId?: string;
  incarnation?: string;
}): DocIdentityResult => deriveDocActor({ ...input, channel: "web" });

export const deriveApiDocActor = (input: {
  userId: string;
  scopes: readonly string[];
  sessionId?: string;
  incarnation?: string;
}): DocIdentityResult => deriveDocActor({ ...input, channel: "api" });

export const derivePluginDocActor = (input: {
  userId: string;
  scopes: readonly string[];
  sessionId?: string;
  incarnation?: string;
}): DocIdentityResult => deriveDocActor({ ...input, channel: "plugin" });

export const deriveMcpDocActor = (input: {
  claims: McpClaims;
  sessionId?: string;
  incarnation?: string;
}): DocIdentityResult => {
  if (input.claims.userId === null) return { ok: false, kind: "unauthorized", reason: "user_required" };
  return deriveDocActor({
    userId: input.claims.userId,
    channel: "mcp",
    scopes: input.claims.scopes,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.incarnation === undefined ? {} : { incarnation: input.incarnation }),
  });
};

export const deriveDocActorFromPayload = (input: {
  authenticated: {
    userId: string;
    channel: DocChannel;
    scopes?: readonly string[];
    sessionId?: string;
    incarnation?: string;
  };
  payload: unknown;
}): DocIdentityResult => {
  const authorship = findClientAuthorshipField(input.payload);
  if (!authorship.ok)
    return {
      ok: false,
      kind: "validation",
      reason: authorship.reason,
      pointer: authorship.pointer,
    };
  if (authorship.field !== null)
    return {
      ok: false,
      kind: "validation",
      reason: "client_authorship_not_allowed",
      pointer: authorship.field.pointer,
    };
  return deriveDocActor({
    userId: input.authenticated.userId,
    channel: input.authenticated.channel,
    ...(input.authenticated.scopes === undefined ? {} : { scopes: input.authenticated.scopes }),
    ...(input.authenticated.sessionId === undefined ? {} : { sessionId: input.authenticated.sessionId }),
    ...(input.authenticated.incarnation === undefined ? {} : { incarnation: input.authenticated.incarnation }),
  });
};

export const docActorChannel = (actor: DocActor): DocChannel => actor.surface as DocChannel;

export const docActorLabel = (input: { name: string; actor: DocActor }): string =>
  docAuthorLabel({ name: input.name, surface: input.actor.surface as DocPermissionSurface });

export const docActorSurfaceLabel = (actor: DocActor): string => docSurfaceLabel(actor.surface as DocPermissionSurface);
