import type { McpClaims } from "@artiflow/mcp-server/claims";

export type McpBearerVerifier = (
  request: Request,
  handler: (request: Request, claims: McpClaims) => Response | Promise<Response>,
) => Promise<Response>;
