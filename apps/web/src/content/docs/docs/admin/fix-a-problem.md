---
title: Fix a server or sign-in problem
description: Find the symptom you see and go to the page that fixes it.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/server-health/
  label: Check server health
---

Browser only. Find your symptom below. Some of the linked fixes need server access.

```text title="Prompt for your agent"
Help me find out what is wrong with our Artiflow server at <your-artiflow-address>. Start by checking <your-artiflow-address>/api/health and /api/version and explain the results. Change nothing without asking me, and never show passwords, keys or tokens.
```

Replace `<your-artiflow-address>` with the address where you open Artiflow. Your agent can only check what it can reach from where it runs.

## Sign-in and accounts

| What you see                                           | Where to fix it                                        |
| ------------------------------------------------------ | ------------------------------------------------------ |
| Nobody is an administrator                             | [Recover access](/docs/admin/recover-access/)          |
| Nobody can sign in                                     | [Recover access](/docs/admin/recover-access/)          |
| Someone forgot their password                          | [Send a reset link](/docs/admin/manage-people/)        |
| An invitation link does not work                       | [Create a new invitation](/docs/admin/invite-people/)  |
| A Google or GitHub button is missing or refuses people | [Google or GitHub sign-in](/docs/admin/google-github/) |
| Company sign-in fails                                  | [Single sign-on](/docs/admin/single-sign-on/)          |
| Someone must lose access today                         | [Remove their access](/docs/admin/remove-access/)      |

## Server

| What you see                                           | Where to fix it                                                |
| ------------------------------------------------------ | -------------------------------------------------------------- |
| The site does not load, or the health check fails      | [Check server health](/docs/admin/server-health/)              |
| The server keeps restarting with a configuration error | [Server settings](/docs/admin/settings/)                       |
| The certificate is never issued                        | [Install Artiflow](/docs/admin/install/)                       |
| Agents cannot connect, or get `401` or `403`           | [Allow agents to reach your server](/docs/admin/allow-agents/) |
| The old version is still shown after an upgrade        | [Upgrade and roll back](/docs/admin/upgrade/)                  |
| You lost data or need an earlier state                 | [Back up and restore](/docs/admin/backup-restore/)             |
