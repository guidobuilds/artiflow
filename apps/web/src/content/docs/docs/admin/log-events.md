---
title: Administrator log events
description: The events Artiflow writes to the server log when accounts, roles and sign-in settings change.
quadrant: reference
reader: administrator
next:
  link: /docs/admin/server-health/
  label: Check server health
---

Needs server access. Administrative actions and emergency sign-ins are written as one JSON object per line to the output of the `api` process. There is no log page or export in the dashboard. Artiflow does not write these lines to a file, so they last as long as your container or process logs.

Each line has a timestamp, a level, the event name, the actor, the actor's role, the subject (an account, a setting, or an account and session), an outcome and, when the request had one, a request identifier.

| Event                                                                     | Written when                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------- |
| `role.granted`, `role.revoked`                                            | A role changes, from the dashboard or the server  |
| `user.updated`                                                            | A name or email is saved                          |
| `user.deactivated`, `user.reactivated`                                    | An account is deactivated or reactivated          |
| `user.purged`                                                             | An account is deleted from the server             |
| `user.registered`                                                         | An invitation is completed                        |
| `session.revoked`, `sessions.revoked`                                     | An administrator closes one or all sessions       |
| `invitation.created`, `invitation.revoked`, `invitation.regenerated`      | An invitation is issued, revoked or regenerated   |
| `password.reset.issued`                                                   | A reset link is issued                            |
| `access.methods.updated`, `access.sso.updated`, `password.policy.updated` | Sign-in or password settings are saved            |
| `login.fallback.used`                                                     | An emergency sign-in is admitted or refused       |
| `email.settings.updated`                                                  | Email settings are saved or delivery is disabled  |
| `email.test.succeeded`, `email.test.failed`                               | A test email is accepted or refused               |
| `email.delivery.succeeded`, `email.delivery.failed`                       | An invitation or reset email is accepted or fails |

## What to expect

- Lines never contain passwords, tokens, invitation or reset links, client secrets or request bodies.
- A fallback attempt for an address with no account is recorded as `unattributed` with the role `anonymous`. The address is not written.
- Refused operations are not logged, apart from emergency sign-ins and failed test or delivery emails. Refused single sign-on attempts leave no line.
- Email lines name the transport, the template, a failure code and the provider message identifier, never the recipient address or the link.
- People closing their own sessions are not logged.
- Server commands that print a link write their log line to standard error, so redirecting standard output keeps only the link.

To follow the log, see [Check server health](/docs/admin/server-health/).
