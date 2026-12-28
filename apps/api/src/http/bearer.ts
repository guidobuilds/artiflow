import type { TokenClaims } from "../identity/token-claims.ts";

export type McpBearerVerifier = (
  request: Request,
  handler: (request: Request, claims: TokenClaims) => Response | Promise<Response>,
) => Promise<Response>;
