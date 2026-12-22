---
title: Add Google or GitHub sign-in
description: Let invited people sign in with their Google or GitHub account.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/single-sign-on/
  label: Set up single sign-on
---

Browser only.

These buttons never create accounts. [Invite people](/docs/admin/invite-people/) first. After that, a
person can use Google or GitHub if the provider confirms that they own the same email address as their
Artiflow account.

You need access to the Google Cloud console or to your GitHub organization. Your server also needs a
secret encryption key before it can store the client secret. If saving fails for that reason, ask
whoever runs the server, or see [Server settings](/docs/admin/settings/).

```text title="Prompt for your agent"
Guide me, one step at a time, through turning on <Google or GitHub> sign-in for Artiflow at
<your Artiflow address>. I will do all the clicking myself. Never ask me to paste the client secret
here. Before any step that changes who can sign in, tell me the effect and how to undo it.
```

Replace the parts in angle brackets with your provider and address.

## Create the app at the provider

In Artiflow, open **Administration > Sign-in methods**. The **Provider registration** panel shows the
addresses to copy. They must match exactly.

For Google:

1. In the Google Cloud console, set up the OAuth consent screen.
2. Create an OAuth client ID of type **Web application**.
3. Add the JavaScript origin to **Authorised JavaScript origins** and the Google redirect URI to
   **Authorised redirect URIs**.

For GitHub:

1. In your organization's **Settings > Developer settings > OAuth Apps**, create a new app.
2. Put the JavaScript origin in **Homepage URL** and the GitHub redirect URI in
   **Authorization callback URL**.
3. Generate a client secret. GitHub shows it once.

## Limit it to your organization

Artiflow does not check your Google Workspace domain or GitHub organization. Set that at the provider:
choose the **Internal** user type for Google, or turn on OAuth App access restrictions for your GitHub
organization.

## Turn it on

1. On **Sign-in methods**, enter the **Client id** and, under **Replace credential**, the client secret.
2. Enable the provider and choose **Save access methods**.
3. In a private window, sign in with an invited account.

If someone sees `signup_disabled`, no account has that email address. If they see
`account_not_linked`, the provider has not verified their address.

Keep password sign-in on if people connect agents. The sign-in screen an agent opens for someone who is
signed out may not show the Google or GitHub buttons.
