export type TokenClaims = { userId: string | null; scopes: string[] };

export function tokenClaimsOf(payload: Record<string, unknown>): TokenClaims {
  const subject = payload.sub;
  const scope = payload.scope;
  return {
    userId: typeof subject === "string" && subject.length > 0 ? subject : null,
    scopes: typeof scope === "string" ? scope.split(" ").filter((value) => value.length > 0) : [],
  };
}
