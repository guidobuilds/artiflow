---
title: Allow agents to reach your server
description: Make sure people's agents, including Claude on the web and ChatGPT, can connect.
quadrant: how-to
reader: administrator
next:
  link: /docs/use/connect-your-agent/
  label: Connect your agent
---

Needs server access.

Agents connect to your Artiflow address followed by `/mcp`, and each person approves access in their
browser. What your server needs depends on where the agent runs.

| Agent                             | Your server must be                          |
| --------------------------------- | -------------------------------------------- |
| An app on the person's computer   | Reachable from that computer                 |
| Claude (web or desktop connector) | Reachable from the internet, with `https://` |
| ChatGPT                           | Reachable from the internet, with `https://` |

Claude and ChatGPT are expected to work but have not yet been validated with Artiflow.

:::caution
Making the server reachable from the internet exposes its sign-in page to everyone. Before you do it,
check your [sign-in methods](/docs/admin/sign-in-methods/) and use HTTPS with a valid certificate.
:::

## Allowed hosts

Your public address (`ARTIFLOW_PUBLIC_ORIGIN`) is already trusted, so most servers need no change.

You only need `ARTIFLOW_ALLOWED_HOSTS` when a proxy passes Artiflow a `Host` header that differs from
the public address. The sign is that the address opens in a browser but agents are refused with `403`.

1. Add the host your proxy sends to `.env.prod`. Separate several with commas. Use a host with an
   optional port, without `https://`, paths or wildcards.

   ```sh
   ARTIFLOW_ALLOWED_HOSTS=internal.example.com:9000
   ```

2. Restart the API so it reads the setting. This interrupts it briefly.

   ```sh
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d api
   ```

Do not add the addresses of Claude, ChatGPT or anyone's computer. The list is for the name your proxy
uses to call Artiflow.

## Check that it worked

Ask one person to [connect their agent](/docs/use/connect-your-agent/) and publish a test page.

```text title="Prompt for your agent"
Check, without changing anything, why agents cannot reach Artiflow at <your Artiflow address>. Look at
public HTTPS, the certificate, the proxy's Host header and the API logs. Do not print secrets or
.env.prod. Tell me the likely cause and wait for my OK before proposing commands that change anything.
```

Replace `<your Artiflow address>` with the address people open in their browser.
