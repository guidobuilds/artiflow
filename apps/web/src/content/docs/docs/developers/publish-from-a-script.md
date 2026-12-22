---
title: Publish from a script
description: Create an artifact once from a file, then update the same one on later runs.
quadrant: how-to
reader: developer
next:
  link: /docs/developers/http-api/
  label: HTTP API reference
---

This script publishes an HTML file and updates the same Page on the next run. It is meant for a person
running it or a job someone starts and approves. It cannot run fully unattended: an access token lasts
900 seconds, getting one takes a browser approval, and there is no service account or permanent API key.

```text title="Prompt for your agent"
Write a script that publishes <path-to-html-file> to <artiflow-origin> through /api/v1 and updates the
same artifact on later runs. Read <artiflow-origin>/openapi.json first. Take the access token from the
ARTIFLOW_TOKEN environment variable and never print it.
```

Replace `<path-to-html-file>` with your file and `<artiflow-origin>` with your instance origin.

## The script

It needs `curl`, `jq`, and `ARTIFLOW_ORIGIN` and `ARTIFLOW_TOKEN` in the environment. See
[Authentication](/docs/developers/authentication/) for the token.

```sh title="publish.sh"
#!/bin/sh
set -eu
file="$1"
state=".artiflow-id"
base="$ARTIFLOW_ORIGIN/api/v1/artifacts"
auth="Authorization: Bearer $ARTIFLOW_TOKEN"
json="Content-Type: application/json"

if [ -f "$state" ]; then
  id=$(cat "$state")
  detail=$(curl -fsS "$base/$id" -H "$auth")
  rev=$(printf '%s' "$detail" | jq -er '.revision.id')
  jq -n --rawfile text "$file" --arg rev "$rev" \
    '{kind:"html", expectedRevisionId:$rev, text:$text}' |
    curl -fsS -X PUT "$base/$id" -H "$auth" -H "$json" --data-binary @-
else
  result=$(jq -n --rawfile text "$file" '{kind:"html", title:"Build report", text:$text}' |
    curl -fsS -X POST "$base" -H "$auth" -H "$json" --data-binary @-)
  printf '%s' "$result" | jq -er '.artifactId' > "$state"
  printf '%s\n' "$result"
fi
```

Run it with `sh publish.sh report.html`. Keep `.artiflow-id` between runs, or each run creates a new
artifact. Because the script reads the current revision just before writing, it replaces changes made
by others since its last run. To refuse instead, save the returned `revisionId` and send that.

## Running for longer than 900 seconds

Request `offline_access` in your own OAuth client and exchange the refresh token for a new access token
with `grant_type=refresh_token`. A refresh token lasts 14 days and is replaced on every use, so save the
new one before doing anything else. If it expires or is lost, a person has to approve access again. The
bundled `api:token` command does not print refresh tokens.
