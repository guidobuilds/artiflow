export type ApiV1Method = "GET" | "HEAD" | "PUT" | "POST" | "PATCH" | "DELETE";

export type ScopeRule = { method: ApiV1Method; path: string; scope: string };

export const API_V1_RULES: readonly ScopeRule[] = [
  { method: "GET", path: "/api/artifacts", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/shared", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/document", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/generation", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/generation/live", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/generation/events", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/bytes", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/revisions", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/comments", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/comments/participants", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/scene/system", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/scene/outline", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/scene/read", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/doc-v2/read", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/doc-v2/history", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/doc-v2/suggestions", scope: "artifacts:read" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/suggestions", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/suggestions/decide", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/suggestions/:suggestionId/decide", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/apply", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/versions", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/doc-v2/restore", scope: "artifacts:write" },
  { method: "PUT", path: "/api/artifacts/:id/document", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/document/apply", scope: "artifacts:write" },
  { method: "PUT", path: "/api/artifacts/:id", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/revisions/:rid/restore", scope: "artifacts:write" },
  { method: "DELETE", path: "/api/artifacts/:id", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/generation", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/generation/update", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/comments", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/scene/apply", scope: "artifacts:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/resolve", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/unresolve", scope: "comments:write" },
  { method: "PATCH", path: "/api/artifacts/:id/comments/:cid", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/assign", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/reactions", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/read", scope: "comments:write" },
  { method: "POST", path: "/api/artifacts/:id/comments/:cid/relink", scope: "comments:write" },
  { method: "DELETE", path: "/api/artifacts/:id/comments/:cid", scope: "comments:write" },
  { method: "GET", path: "/api/links/resolve", scope: "artifacts:read" },
  { method: "GET", path: "/api/artifacts/:id/shares", scope: "shares:manage" },
  { method: "POST", path: "/api/artifacts/:id/shares", scope: "shares:manage" },
  { method: "PATCH", path: "/api/artifacts/:id/shares/:cid", scope: "shares:manage" },
  { method: "DELETE", path: "/api/artifacts/:id/shares/:cid", scope: "shares:manage" },
  { method: "GET", path: "/api/artifacts/:id/links", scope: "shares:manage" },
  { method: "POST", path: "/api/artifacts/:id/links", scope: "shares:manage" },
  { method: "POST", path: "/api/artifacts/:id/links/:cid/rotate", scope: "shares:manage" },
  { method: "DELETE", path: "/api/artifacts/:id/links/:cid", scope: "shares:manage" },
];

const exact = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .replace(/\/:rid/g, "/[^/]+")
      .replace(/\/:cid/g, "/[^/]+")
      .replace(/\/:id/g, "/[^/]+")}$`,
  );

const RULES = API_V1_RULES.map((rule) => ({ ...rule, pattern: exact(rule.path) }));

export function requiredScope(method: ApiV1Method, rewrittenPath: string): string | null {
  const effective: ApiV1Method = method === "HEAD" ? "GET" : method;
  for (const rule of RULES) {
    if (rule.method === effective && rule.pattern.test(rewrittenPath)) return rule.scope;
  }
  return null;
}
