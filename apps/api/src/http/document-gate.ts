import type { Context } from "hono";

import { MAX_ARTIFACT_BYTES } from "../adapters/postgres/db/artifact-schema.ts";
import type { AppDb } from "../adapters/postgres/db/client.ts";
import { documentFor, type DocRow } from "../adapters/postgres/document-access.ts";
import { canEdit } from "../application/access/document-access.ts";
import { isTabId, MAIN_TAB_ID } from "../application/documents/service.ts";
import type { AuthInstance } from "../auth.ts";
import type { McpBearerVerifier } from "./bearer.ts";
import { isJsonContentType, isUuid } from "./index.ts";
import { readPrincipal } from "./principal.ts";

export type DocumentSessionOptions = { auth: AuthInstance; publicOrigin: string; principal?: true };

export const maxBytes = (cap?: number): number => Math.min(cap ?? MAX_ARTIFACT_BYTES, MAX_ARTIFACT_BYTES);

export type DocGate = { userId: string; row: DocRow };

export type EditingSession = {
  sessionUserId: (c: Context) => Promise<string | null>;
  guard: (c: Context) => Response | null;
};

export function editingSession(options: DocumentSessionOptions): EditingSession {
  const { auth, publicOrigin } = options;
  return {
    sessionUserId: async (c: Context): Promise<string | null> => {
      const bearerUserId = options.principal ? readPrincipal(c.req.raw.headers)?.userId : undefined;
      if (bearerUserId) return bearerUserId;
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      const id = session?.user?.id;
      return typeof id === "string" && id.length > 0 ? id : null;
    },
    guard: (c: Context): Response | null => {
      if (options.principal) return null;
      if (c.req.header("origin") !== publicOrigin) return c.json({ error: "origin_not_allowed" }, 403);
      if (!isJsonContentType(c.req.header("content-type"))) return c.json({ error: "json_content_type_required" }, 415);
      return null;
    },
  };
}

export async function docGateFor(
  c: Context,
  db: AppDb,
  sessionUserId: EditingSession["sessionUserId"],
): Promise<DocGate | Response> {
  const artifactId = c.req.param("id") ?? "";
  if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
  const userId = await sessionUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const row = await documentFor(db, userId, artifactId);
  if (!row) return c.json({ error: "not_found" }, 404);
  return { userId, row };
}

export function serveReadable(
  c: Context,
  sessionUserId: (c: Context) => Promise<string | null>,
  bearerVerifier: McpBearerVerifier | undefined,
  respond: (userId: string) => Promise<Response>,
): Promise<Response> {
  if (c.req.raw.headers.has("authorization")) {
    if (bearerVerifier === undefined) return Promise.resolve(c.json({ error: "unauthorized" }, 401));
    return bearerVerifier(c.req.raw, (_request, claims) => {
      if (!claims.userId) {
        c.header("www-authenticate", 'Bearer error="invalid_token"');
        return c.json({ error: "unauthorized" }, 401);
      }
      if (!claims.scopes.includes("artifacts:read")) {
        c.header("www-authenticate", 'Bearer error="insufficient_scope", scope="artifacts:read"');
        return c.json({ error: "insufficient_scope" }, 401);
      }
      return respond(claims.userId);
    });
  }
  return sessionUserId(c).then((userId) => (userId ? respond(userId) : c.json({ error: "unauthorized" }, 401)));
}

export const requireEditor = (c: Context, row: DocRow): Response | null =>
  canEdit(row) ? null : c.json({ error: "forbidden" }, 403);

export const requireCurrent = (c: Context, row: DocRow): Response | null =>
  row.revisionId && row.storageKey && row.sha256 ? null : c.json({ error: "no_current_revision" }, 409);

export const tabIdFromQuery = (c: Context): string | null => {
  const raw = c.req.query("tabId");
  if (raw === undefined || raw.length === 0) return MAIN_TAB_ID;
  return isTabId(raw) ? raw : null;
};

export const tabIdFromBody = (body: { tabId?: unknown } | null): string | null => {
  const raw = body?.tabId;
  if (raw === undefined) return MAIN_TAB_ID;
  return typeof raw === "string" && isTabId(raw) ? raw : null;
};
