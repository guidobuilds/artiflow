import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { refusal, type ToolReply } from "@artiflow/mcp-server/constants";
import type { McpClaims } from "../claims.ts";
import type { ArtifactToolOptions } from "../options.ts";

type Access = { ok: true; userId: string } | { ok: false; reply: ToolReply };

export type ToolContext = {
  server: McpServer;
  options: ArtifactToolOptions;
  claims: McpClaims;
  scope: string;
  readScope: string;
  allow: (needed: string) => Access;
  viewerLink: (artifactId: string) => { url?: string };
};

export function toolContextOf(registration: Omit<ToolContext, "allow" | "viewerLink">): ToolContext {
  const { options, claims } = registration;
  const allow = (needed: string): Access => {
    if (!claims.userId)
      return { ok: false, reply: refusal("invalid_token", "the access token carries no subject claim") };
    if (!claims.scopes.includes(needed))
      return {
        ok: false,
        reply: refusal("insufficient_scope", `WWW-Authenticate: Bearer error="insufficient_scope", scope="${needed}"`, {
          scope: needed,
        }),
      };
    return { ok: true, userId: claims.userId };
  };
  const viewerLink = (artifactId: string): { url?: string } => {
    const url = options.viewerUrl?.(artifactId);
    return url === undefined ? {} : { url };
  };
  return { ...registration, allow, viewerLink };
}
