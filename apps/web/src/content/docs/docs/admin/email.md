---
title: Set up email delivery
description: Choose how Artiflow sends invitations and password reset links, test it, and know what happens when an email fails.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/allow-agents/
  label: Allow agents to reach your server
---

Browser only.

A new server sends no email. Once a transport is configured and enabled, inviting a person or issuing a reset link also emails the link to that address. The link is still shown once on screen, so you can always share it yourself.

Only two messages exist: the invitation and the password reset link. Comments, shares and other events never send email.

## Choose a transport

Open **Administration > Email**. Pick the one transport this instance sends through:

| Transport        | Signs in with                                             | Sends as                       |
| ---------------- | --------------------------------------------------------- | ------------------------------ |
| Microsoft 365    | An Entra application: tenant ID, client ID and secret     | A mailbox in the tenant        |
| Google Workspace | A service account key with domain-wide delegation         | A user in the Workspace domain |
| SMTP             | A username and password, or nothing for an internal relay | An address the server accepts  |

Configure the sender name, an optional Reply-To address and an optional subject prefix. The sender name defaults to `Artiflow`.

## Test before saving

Choose **Send the test email to**, enter an address you can check, and choose **Save and send test email**. Artiflow sends the test through the settings on screen and stores them only if the provider accepts the message. A failed test names the cause and saves nothing, so the transport that was already working keeps working.

Acceptance means the provider took the message, not that it reached the inbox. Check that the test arrived.

Credentials need the encryption key on the server. See [Server settings](/docs/admin/settings/). They are stored encrypted and no page or answer ever returns them. A stored secret shows as **Configured** with a **Change** button. Switching transports keeps the other transports' stored secrets.

A stored SMTP password must be entered again when the **Host** changes or when **Connection security** is set to **None**, so it is never sent to a server it was not entered for.

## Turn delivery off

Set **Email delivery** to **Disabled**. It saves at once, without a test, and keeps the transport settings and secrets. Invitations and reset links are no longer emailed, and the pages go back to showing the one-time link to share yourself. Turning delivery back on needs a passing test email.

## When an email fails

A failed email never costs the link. The invitation or reset link is already valid and is still shown once on screen, with the reason the email failed beside it, so you can share it yourself.

Each send is tried twice, with ten seconds for each attempt. After a timeout the message may still have been sent; a duplicate carries the same link.

A request that sends an email can take around 21 seconds. If you run your own reverse proxy, give the API at least 30 seconds to answer, or the proxy may drop the answer that carries the link. If that happens, regenerate the invitation or issue another reset link.

## Microsoft 365

Register a single-tenant application in the Microsoft Entra admin center, create a client secret and give the application permission to send. There are two ways to give it:

- **RBAC for Applications in Exchange Online, recommended.** An Exchange administrator assigns the `Application Mail.Send` role with a management scope that holds only the sender mailbox. Do not also grant `Mail.Send` in Entra: the two grants add up, and the tenant-wide one removes the limit.
- **The `Mail.Send` application permission in Entra, with admin consent.** The application can then send as any mailbox in the tenant. `New-ApplicationAccessPolicy` can restrict this grant, but it is the legacy mechanism that RBAC for Applications replaces.

Microsoft documents a delay of 30 minutes to 2 hours before permission changes apply. See [RBAC for Applications](https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac).

## Google Workspace

Enable the Gmail API in a Google Cloud project, create a service account there and download a JSON key. In the Google Admin console, under **Security**, **API controls**, **Domain-wide delegation**, authorize the service account's numeric client ID for this scope only:

```text
https://www.googleapis.com/auth/gmail.send
```

A new authorization can take up to 24 hours. It lets the service account send as any user in the domain, so protect the key as you would a password.

## SMTP

**STARTTLS** refuses to send if the server cannot upgrade the connection, and **Implicit TLS** is encrypted from the first byte. **None** sends the password, the recipients and the account links in plain text: use it only for a relay on a network you trust. Certificates are always verified. For a server with a private certificate authority, mount its certificate in the `api` container and set `NODE_EXTRA_CA_CERTS` to that path.

## Reach the inbox

Artiflow does not sign messages or manage DNS. Publish SPF, DKIM and DMARC records for the sender's domain as your provider describes, or the messages may be accepted and then filed as spam.

## What is recorded

Delivery is written to the [administrator log](/docs/admin/log-events/) as `email.delivery.succeeded` or `email.delivery.failed`, together with the settings and test events. Lines name the transport, the template, a failure code and the provider's message identifier, never the recipient address, the link or a credential.
