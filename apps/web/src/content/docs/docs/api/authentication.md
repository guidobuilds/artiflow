---
title: Get an API token
description: Obtain an OAuth 2.1 access token for your Artiflow instance with the bundled CLI, then use it from curl or the API playground.
quadrant: how-to
reader: integrator
sidebar:
  order: 1
next:
  link: /docs/api/http-api/
  label: HTTP API reference
---

The public `/api/v1` API is bearer-only, and the token comes from the same instance you call. This
guide gets you a working access token with the bundled `api:token` command, then shows the two places
you use it: a `curl` request and the playground on the [HTTP API reference](/docs/api/http-api/).

## Prerequisites

- An account on the instance, with a role that can see the artifacts you want to call.
- A browser where you can sign in to that instance.
- A checkout of the Artiflow repository and Bun on the machine that runs the command.

## Get a token

1. Run the command from the repository root. Replace the origin and pass the scopes your calls need.

   ```sh
   bun run api:token -- --origin https://artifacts.example.com --scope "artifacts:read artifacts:write"
   ```

   The command discovers the instance's OAuth configuration, registers a public client on your behalf,
   and prints an authorization URL. It listens on a loopback port for the redirect.

2. Open the printed URL in a browser and sign in to the instance. Approve the consent screen for the
   scopes you requested. The browser returns to the loopback address and shows a short completion page;
   you can close it.

3. Read the token from standard output. Diagnostics and the authorization URL go to standard error, so
   only the access token reaches standard output:

   ```text
   Open this URL in your browser to authorize:
   https://artifacts.example.com/api/auth/oauth2/authorize?response_type=code&client_id=...&redirect_uri=http%3A%2F%2F127.0.0.1%3A4919%2Fcallback&scope=artifacts%3Aread+artifacts%3Awrite&state=...&code_challenge=...&code_challenge_method=S256&resource=https%3A%2F%2Fartifacts.example.com%2Fapi%2Fv1
   <access token>
   ```

   To keep the token in a shell variable, capture standard output. The authorization URL still prints
   to the terminal, because only standard output is captured:

   ```sh
   ARTIFLOW_TOKEN="$(bun run api:token -- --origin https://artifacts.example.com --scope "artifacts:read")"
   ```

The command never writes to disk. Run `bun run api:token -- --help` for the option list. Exit code `0`
means the token was printed, `1` means the authorization server refused the request, and `2` is a usage
error.

## What the command does

The command is a small OAuth 2.1 client, and doing it by hand means the same requests:

1. It reads `/.well-known/oauth-protected-resource/api/v1` to find the resource identifier and the
   authorization server for `/api/v1`.
2. It reads the authorization server metadata at
   `/.well-known/oauth-authorization-server/api/auth`, which publishes the authorization, token and
   registration endpoints.
3. It registers a public native client (`application_type: "native"`,
   `token_endpoint_auth_method: "none"`) with an `http://127.0.0.1` loopback redirect URI, then starts a
   listener on that port.
4. It builds an authorization URL with PKCE `S256`, a random `state`, and
   `resource=<origin>/api/v1`. The resource parameter is required: without it the instance refuses the
   request instead of issuing a token that `/api/v1` would reject.
5. When the browser redirects back, it checks `state` and exchanges the code and PKCE verifier at the
   token endpoint.

The instance issues a self-contained JWT. It is audience-bound to `<origin>/api/v1` and valid for
**900 seconds**.

## Scopes

Request only the scopes the calls need. A token that lacks the scope an operation requires is refused
with `403 insufficient_scope`, and the `WWW-Authenticate` header names the missing scope.

| Scope             | Grants                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `artifacts:read`  | List, detail, document source, bytes, revisions, comments and scene reads on readable artifacts                               |
| `artifacts:write` | Create an artifact; save a document, replace bytes, restore a revision, apply scene operations and delete an artifact you own |
| `comments:write`  | Create, resolve, unresolve and delete comments                                                                                |
| `shares:manage`   | List, grant and revoke invitations; list, create, rotate and revoke public links                                              |
| `offline_access`  | A refresh token. Authorization-server only, so the API resource document does not list it                                     |

The [HTTP API reference](/docs/api/http-api/) has the scope for every operation in one table.

## Refresh and lifetime

An access token lasts 900 seconds. The instance cannot revoke an access token server-side, so request
only the scopes you need and keep the token out of shared logs.

A refresh token lasts 14 days and is issued only when the authorization request includes
`offline_access`. Refresh tokens rotate on every use: each refresh returns a new refresh token, and
replaying the previous one is `invalid_grant`. The `api:token` command prints only the access token, so
a client that needs to refresh without another browser sign-in has to keep the refresh token itself.

## Use the token

Send the token in the `Authorization` header. No cookie, API key or query parameter carries it.

```sh
curl -sS "https://artifacts.example.com/api/v1/artifacts" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN"
```

```json
{
  "artifacts": [
    {
      "id": "3f0f0b1e-2b6b-4a5e-9b7b-6a1c2d3e4f50",
      "title": "Release checklist",
      "kind": "html",
      "createdAt": "2026-02-04T09:12:44.001Z",
      "updatedAt": "2026-02-04T09:12:44.001Z",
      "observedSizeBytes": 132,
      "revisionCount": 1,
      "currentRevisionId": "8c2d4a10-9e3f-4b6a-8f1d-2c3b4a596877",
      "sha256": "0b1e...c9a"
    }
  ]
}
```

On the [HTTP API reference](/docs/api/http-api/), paste the token into the bearer authentication field
in the playground, choose your instance origin in the server selector, and send a request. The browser
calls your instance directly; no third-party proxy sees the token.

## Troubleshooting

| Symptom                                        | Likely cause                                                               | Fix                                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `api-token: --origin and --scope are required` | A required flag is missing                                                 | Pass both flags; exit code `2` confirms a usage error                         |
| `api-token: unknown option`                    | The flag name is misspelled                                                | Use `--origin` and `--scope`, or run `--help`                                 |
| `api-token: invalid_target`                    | The instance does not serve the `/api/v1` resource the command requested   | Use an instance that publishes `/.well-known/oauth-protected-resource/api/v1` |
| `401 invalid_token` from the API               | The token is missing, expired or issued for another resource               | Get a fresh token with the same command                                       |
| `403 insufficient_scope` from the API          | The token does not carry the operation's scope                             | Re-run the command with the scope named in `WWW-Authenticate`                 |
| The browser shows an authorization error       | Consent was denied, or the redirect did not return to the loopback address | Re-run the command and approve the consent screen                             |

## Related

- [HTTP API reference](/docs/api/http-api/) lists every route, its request body and its responses.
- [Limits](/docs/api/limits/) covers token lifetimes, size caps and request limits.
- [Connect an agent](/docs/connect/mcp/) shows the separate MCP resource and its scopes.
