import { randomUUID } from "node:crypto";

import type { McpClaims } from "@artiflow/mcp-server/claims";
import {
  deriveDocV2AuthorKind,
  docV2AuthorLabel,
  docV2SurfaceLabel,
  type DocV2PermissionSurface,
} from "@artiflow/domain/doc-v2-permissions";

import type { DocV2Actor } from "../domain/documents/doc-v2-persistence.ts";

export const DOC_V2_CHANNELS = ["web", "mcp", "plugin", "api"] as const;
export type DocV2Channel = (typeof DOC_V2_CHANNELS)[number];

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

export type DocV2IdentityFailure = {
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

export type DocV2IdentityResult = { ok: true; actor: DocV2Actor } | DocV2IdentityFailure;

const isChannel = (value: unknown): value is DocV2Channel =>
  typeof value === "string" && (DOC_V2_CHANNELS as readonly string[]).includes(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pointerOf = (base: string, key: string | number): string =>
  `${base}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

export const DOC_V2_AUTHORSHIP_SCAN_MAX_DEPTH = 64;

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
    if (depth > DOC_V2_AUTHORSHIP_SCAN_MAX_DEPTH)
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
      maxDepth: DOC_V2_AUTHORSHIP_SCAN_MAX_DEPTH,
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
}): DocV2IdentityFailure | null => {
  if (typeof input.userId !== "string" || input.userId.length === 0 || input.userId.length > 200)
    return { ok: false, kind: "unauthorized", reason: "user_required" };
  if (!isChannel(input.channel)) return { ok: false, kind: "validation", reason: "channel_invalid" };
  if (typeof input.sessionId !== "string" || !CONTEXT_PATTERN.test(input.sessionId))
    return { ok: false, kind: "validation", reason: "session_invalid" };
  if (typeof input.incarnation !== "string" || !CONTEXT_PATTERN.test(input.incarnation))
    return { ok: false, kind: "validation", reason: "incarnation_invalid" };
  return null;
};

export const deriveDocV2Actor = (input: {
  userId: string;
  channel: DocV2Channel;
  sessionId?: string;
  incarnation?: string;
  scopes?: readonly string[];
}): DocV2IdentityResult => {
  const sessionId = input.sessionId ?? `doc2-session-${randomUUID()}`;
  const incarnation = input.incarnation ?? `doc2-incarnation-${randomUUID()}`;
  const failure = validateIdentity({
    userId: input.userId,
    channel: input.channel,
    sessionId,
    incarnation,
  });
  if (failure !== null) return failure;
  const surface = input.channel as DocV2PermissionSurface;
  const actor: DocV2Actor = {
    authorId: input.userId,
    authorKind: deriveDocV2AuthorKind(surface),
    surface,
    sessionId,
    incarnation,
    ...(input.scopes === undefined ? {} : { scopes: [...input.scopes] }),
  };
  return { ok: true, actor };
};

export const deriveWebDocV2Actor = (input: {
  userId: string;
  sessionId?: string;
  incarnation?: string;
}): DocV2IdentityResult => deriveDocV2Actor({ ...input, channel: "web" });

export const deriveApiDocV2Actor = (input: {
  userId: string;
  scopes: readonly string[];
  sessionId?: string;
  incarnation?: string;
}): DocV2IdentityResult => deriveDocV2Actor({ ...input, channel: "api" });

export const derivePluginDocV2Actor = (input: {
  userId: string;
  scopes: readonly string[];
  sessionId?: string;
  incarnation?: string;
}): DocV2IdentityResult => deriveDocV2Actor({ ...input, channel: "plugin" });

export const deriveMcpDocV2Actor = (input: {
  claims: McpClaims;
  sessionId?: string;
  incarnation?: string;
}): DocV2IdentityResult => {
  if (input.claims.userId === null) return { ok: false, kind: "unauthorized", reason: "user_required" };
  return deriveDocV2Actor({
    userId: input.claims.userId,
    channel: "mcp",
    scopes: input.claims.scopes,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.incarnation === undefined ? {} : { incarnation: input.incarnation }),
  });
};

export const deriveDocV2ActorFromPayload = (input: {
  authenticated: {
    userId: string;
    channel: DocV2Channel;
    scopes?: readonly string[];
    sessionId?: string;
    incarnation?: string;
  };
  payload: unknown;
}): DocV2IdentityResult => {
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
  return deriveDocV2Actor({
    userId: input.authenticated.userId,
    channel: input.authenticated.channel,
    ...(input.authenticated.scopes === undefined ? {} : { scopes: input.authenticated.scopes }),
    ...(input.authenticated.sessionId === undefined ? {} : { sessionId: input.authenticated.sessionId }),
    ...(input.authenticated.incarnation === undefined ? {} : { incarnation: input.authenticated.incarnation }),
  });
};

export const docV2ActorChannel = (actor: DocV2Actor): DocV2Channel => actor.surface as DocV2Channel;

export const docV2ActorLabel = (input: { name: string; actor: DocV2Actor }): string =>
  docV2AuthorLabel({ name: input.name, surface: input.actor.surface as DocV2PermissionSurface });

export const docV2ActorSurfaceLabel = (actor: DocV2Actor): string =>
  docV2SurfaceLabel(actor.surface as DocV2PermissionSurface);
