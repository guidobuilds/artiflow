---
title: HTTP quickstart
description: Get a token, create a Page over HTTP and update it.
quadrant: tutorial
reader: developer
next:
  link: /docs/developers/mcp-quickstart/
  label: MCP quickstart
---

At the end you have a Page on your instance, created and then updated with `curl`.

## What you need

- An account on the instance and a browser to sign in.
- A checkout of the Artiflow repository and Bun, for the `api:token` command.
- `curl`.

`https://artifacts.example.com` is a placeholder. Use your instance origin without a trailing slash.

## 1. Get a token

From the repository root:

```sh
export ARTIFLOW_ORIGIN="https://artifacts.example.com"
export ARTIFLOW_TOKEN="$(bun run api:token -- --origin "$ARTIFLOW_ORIGIN" --scope "artifacts:read artifacts:write")"
```

Open the URL the command prints, sign in and approve. The token lasts 900 seconds.

## 2. Create a Page

```sh
curl -sS -X POST "$ARTIFLOW_ORIGIN/api/v1/artifacts" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"html","title":"Release notes","text":"<!doctype html><h1>Release notes</h1>"}'
```

The server answers `201` with `artifactId`, `revisionId`, `revisionNumber`, `sizeBytes`,
`observedSizeBytes` and `sha256`. Open `<origin>/artifact/<artifactId>` while signed in to see it.

## 3. Update it

Send the `revisionId` you received as `expectedRevisionId`. `kind` is required and must match.

```sh
curl -sS -X PUT "$ARTIFLOW_ORIGIN/api/v1/artifacts/<artifactId>" \
  -H "Authorization: Bearer $ARTIFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"html","expectedRevisionId":"<revisionId>","text":"<!doctype html><h1>Release notes, updated</h1>"}'
```

The answer is `200` with the new `revisionId` and `revisionNumber` `2`. If someone saved in between, you
get `409 concurrent_commit` with `currentRevisionId`. See
[Responses, errors and version conflicts](/docs/developers/errors/).

This route creates `html`, `canvas` and `deck` artifacts. A Doc is created with
`POST /api/v1/artifacts/generation`, described in the [HTTP API reference](/docs/developers/http-api/).
