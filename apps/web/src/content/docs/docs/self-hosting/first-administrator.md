---
title: The first administrator
description: Create the first account with an invitation, grant it the administrator role, and use the same flow for every later account.
quadrant: how-to
reader: operator
sidebar:
  order: 3
next:
  link: /docs/self-hosting/upgrades/
  label: Upgrade and roll back
---

A fresh instance has no accounts, and the browser cannot create one: public registration is closed in
every profile and the API refuses `POST /api/auth/sign-up/email`. You create the first account with an
invitation, then grant it the administrator role. Every later account starts the same way, with an
invitation and an optional role.

The commands run in the `api` container of the production stack as `arti <command>`, or from a
repository checkout as `bun run arti -- <command>`. The examples below use the legacy `bun run`
scripts, which remain as shims with the same output; [The arti command line](/docs/self-hosting/arti/)
has the same steps with `arti`.

## 1. Invite the address

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api bun run user:invite person@example.com
```

The command prints exactly one line: the registration URL.

```text
https://artifacts.example.com/register#token=<token>
```

Standard output carries the link alone. The `invitation.created` audit line goes to standard error, so a
caller that redirects standard output keeps the link untouched. Hand the link to the person directly,
out of band. It is single use, expires 24 hours after it is issued, and only a SHA-256 digest of the
token is stored, so a database read never yields a usable link. A new instance sends no
email; once [email delivery](/docs/self-hosting/administration/#email-delivery) is on, the command also
emails the link. Possession of the link is not treated as proof of the mailbox.

The command refuses an address that already holds an account, a malformed address, and a missing or
extra argument. Each refusal writes one line to standard error and exits `1`, and nothing changes.
[Console commands](/docs/self-hosting/console-commands/) has the exact wording of the legacy shims,
and [The arti command line](/docs/self-hosting/arti/) has the current command and exit codes.

## 2. The person completes the invitation

1. The person opens the link. Opening it only previews the invitation: loading the page consumes nothing.
2. The page shows the invited address as read-only, because the invitation is bound to that address, and
   asks for a name and a password. The password rules are the instance's policy, shown before the person
   chooses.
3. Submitting creates the account as an active `member` and signs it in through the normal password
   login, landing on the library.
4. If that automatic sign-in fails, the page shows the created confirmation with a link to the sign-in
   form instead of retrying the consumed invitation. Every later attempt with the same link is refused.

The account keeps `emailVerified: false`: the instance verifies no address, even when it emailed the link. An
expired, consumed, revoked, tampered or incomplete link answers one generic refusal that asks for a new
invitation, so the page never reveals which of those happened.

![The invitation page Create your account, with the invited email fixed, a Name field, the password policy and a Password field.](../../../../assets/docs/register.png)

## 3. Grant the administrator role

An invitation always creates a member. Grant the role with:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api bun run admin:grant person@example.com
```

The role is written in one transaction with a `role.granted` line that names `console` as the actor, so
the recovery is traceable without an administrator having done it. The command never creates an account
and never changes a status: granting a deactivated account stores the role, and that account still
cannot sign in.

An unknown address is refused with:

```text
admin:grant: no account exists for that address; invite it with user:invite first.
```

Confirm the result:

```sh
docker compose --env-file .env.prod -f docker-compose.prod.yml exec api bun run admin:list
```

One address per line, sorted, and nothing else. An empty answer with exit status `0` means the instance
has no administrator at all, which [Recover access and remove a person](/docs/self-hosting/recovery/)
covers.

## 4. Sign in and check the area

Sign in at `https://artifacts.example.com/login` with the invited address and the password the person
chose. The account menu of the library offers **Administration** because the stored role is
administrator, and `/admin/users` lists the account. A signed-in member who opens `/admin/users`
directly gets a plain refusal, and the API refuses the same request with `administrator_required`.

[Administer accounts and sign-in](/docs/self-hosting/administration/) describes the directory, the role
toggle, the password policy and the log.

![The Users directory listing María García as Administrator and Tomás Pérez as Member, both active and signing in with a password.](../../../../assets/docs/admin-users.png)

## Every later account

Invite from `/admin/invitations` or with `user:invite`, and keep the link rules above. The page lists
what is pending, with the address, the issuing administrator, the issue day and the expiry, and offers
**Revoke** and **Regenerate**; regenerating revokes the previous link in the same transaction. An
invitation issued for the address of a deactivated account reactivates that account and binds the
invitation to it, while `user:invite` refuses a deactivated address. Use the page, or run
`bun run user:activate` first.

A password reset link is not an invitation: it replaces the password of an existing account and never
creates one. [Recover access and remove a person](/docs/self-hosting/recovery/) has the procedure.

## Next

[Upgrade and roll back](/docs/self-hosting/upgrades/) moves the instance to a new release and back
again when a release goes wrong.
