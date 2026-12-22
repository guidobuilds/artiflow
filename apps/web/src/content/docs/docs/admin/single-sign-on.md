---
title: Set up single sign-on
description: Connect your company's identity provider, test it, and know how to get back in.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/allow-agents/
  label: Allow agents to reach your server
---

Browser only.

Artiflow supports one OpenID Connect (OIDC) provider, such as Microsoft Entra ID. SAML is not
supported.

:::caution
Enabling the connection takes effect at once for everyone and replaces the password form and social
buttons. Keep password sign-in on, confirm that your administrator password works, and keep your
current window open until you have tested. Only active administrators can use emergency access.
:::

```text title="Prompt for your agent"
Guide me, one step at a time, through setting up single sign-on for Artiflow at
<your Artiflow address> with <your identity provider>. I will do all the clicking. Never ask me to
paste the client secret here. Make sure I keep a way back in before I enable it.
```

Replace the parts in angle brackets with your address and provider name.

## Register Artiflow with your provider

Create an application and add this redirect address. **Enterprise SSO** shows it with a copy button.

```text
https://artifacts.example.com/api/auth/sso/callback/artiflow
```

`artifacts.example.com` is a placeholder for your address. Create a client secret. In Entra, choose a
single-tenant application and use the issuer
`https://login.microsoftonline.com/<tenant id>/v2.0`, with your tenant ID. Shared addresses such as
`/common` are refused.

## Enable it

1. Open **Administration > Enterprise SSO**.
2. Enter the **Display name** (the button label), **Issuer**, **Client id** and, under
   **Replace client secret**, the secret.
3. To create accounts on first sign-in, turn on **Just-in-time provisioning** and list your
   **Allowed domains**. New accounts are ordinary members. If it is off, people need an account first.
4. Set **Connection state** to **Enabled** and choose **Save connection**.

Saving a secret needs an encryption key on the server, see [Server settings](/docs/admin/settings/).

## Test before relying on it

In a private window, sign in with a company account. Then try an account from outside your company and
confirm that it is refused. If something is wrong, go back to your open window, set the connection to
**Disabled** and save.

Refused single sign-on attempts are not written to the server log. Note the message on screen. Some
causes only show a general "sign-in was refused" message.

## Get back in

Open `https://artifacts.example.com/login?fallback=1` and sign in as an administrator, then disable or
fix the connection. This works only while password, Google or GitHub sign-in is still on. If all of
them are off and single sign-on breaks, there is no server command to turn them back on.
