---
title: Authentication
description: Get an OAuth 2.1 access token, choose scopes and handle expiry.
quadrant: reference
reader: developer
next:
  link: /docs/developers/publish-from-a-script/
  label: Publish from a script
---

The `/api/v1` API accepts only bearer tokens issued by the instance you call. No cookie, API key or query
parameter carries them. A person approves access in a browser; there is no machine-to-machine token.

## Get a token with api:token

You need an account that can see the artifacts you want, a browser, a checkout of the repository and Bun.

```sh
bun run api:token -- --origin https://artifacts.example.com --scope "artifacts:read artifacts:write"
```

Replace the placeholder origin. Open the printed URL, sign in and approve. Only the access token goes to
standard output; the URL and diagnostics go to standard error. The command never writes to disk. Run it
with `--help` for the options. Exit code `0` means the token was printed, `1` means the authorization
server refused the request and `2` is a usage error.

## The OAuth flow

To write your own client, send the same requests:

1. Read `/.well-known/oauth-protected-resource/api/v1` for the resource identifier and authorization server.
2. Read `/.well-known/oauth-authorization-server/api/auth` for the authorization, token and registration endpoints.
3. Register a public native client (`application_type: "native"`, `token_endpoint_auth_method: "none"`) with an `http://127.0.0.1` loopback redirect URI, and listen on that port.
4. Build an authorization URL with PKCE `S256`, a random `state` and `resource=<origin>/api/v1`. Without the resource parameter the instance refuses the request.
5. When the browser redirects back, check `state` and exchange the code and PKCE verifier at the token endpoint.

The access token is a self-contained JWT, bound to the audience `<origin>/api/v1`. The MCP endpoint is a
separate resource, `<origin>/mcp`.

## Scopes

| Scope             | Grants                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `artifacts:read`  | List, detail, document source, bytes, revisions, comments and scene reads on readable artifacts                               |
| `artifacts:write` | Create an artifact; save a document, replace bytes, restore a revision, apply scene operations and delete an artifact you own |
| `comments:write`  | Create, resolve, unresolve and delete comments                                                                                |
| `shares:manage`   | List, grant and revoke invitations; list, create, rotate and revoke public links                                              |
| `offline_access`  | A refresh token. Authorization server only, so the API resource document does not list it                                     |

The [HTTP API reference](/docs/developers/http-api/) has the scope for every operation.

## Lifetime and refresh

An access token lasts 900 seconds. The instance cannot revoke it server-side, so request only the scopes
you need and keep it out of logs.

A refresh token lasts 14 days and is issued only when the authorization request includes
`offline_access`. Refresh tokens rotate on every use: store the new one each time. Replaying an old one
is `invalid_grant`. The `api:token` command prints only the access token, so a client that refreshes must
run the flow itself and keep the refresh token.

## Troubleshooting

| Symptom                                        | Likely cause                                                       | Fix                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| `api-token: --origin and --scope are required` | A flag is missing                                                  | Pass both flags                                      |
| `api-token: unknown option`                    | A flag is misspelled                                               | Use `--origin` and `--scope`, or run `--help`        |
| `api-token: invalid_target`                    | The instance does not serve the `/api/v1` resource                 | Check `/.well-known/oauth-protected-resource/api/v1` |
| `401 invalid_token`                            | Token missing, expired or for another resource                     | Get a new token                                      |
| `403 insufficient_scope`                       | The token lacks the scope                                          | Request the scope named in `WWW-Authenticate`        |
| The browser shows an authorization error       | Consent denied, or the redirect did not reach the loopback address | Run the command again and approve                    |
