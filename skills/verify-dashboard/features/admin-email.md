---
routes: ["/admin/email"]
---

# Email delivery

An administrator chooses how the instance sends invitations and password reset links, proves it with
a test email, and turns delivery off. Issuing an invitation or a reset link then reports whether the
email was accepted, beside the one-time link.

## Sub-features

- `email-unconfigured` shows that nothing is emailed until a transport is saved.
- `email-smtp` saves an SMTP server once it accepts the test email.
- `email-test-failure` names the cause of a refused test and keeps what was stored.
- `email-disable` stops delivery at once and keeps the settings.
- `email-delivery-result` shows the outcome of the email beside an invitation or reset link.

## How to get to it (user POV)

- Open `/admin/email`, or choose **Email** under **Delivery** in the administration sidebar.
- Issue an invitation at `/admin/invitations`, or a reset link from a user at `/admin/users`.

## Driving it with verify-dashboard

Preconditions:

- The signed-in owner is an administrator: `bun run arti -- admin grant e2e-owner@example.test`.
- The API runs with `ARTIFLOW_SECRET_ENCRYPTION_KEY` set to 32 bytes in base64.
- An SMTP server that keeps what it receives and relays nothing listens on `127.0.0.1:2525` and offers
  no authentication.
- No email transport is stored yet.

Steps:

- **Open the page.** `node scripts/verify-dashboard.mjs goto /admin/email`, then
  `node scripts/verify-dashboard.mjs aria email-unconfigured`. **Delivering now** reads
  `Not configured` and no **Send through** option is pressed.
- **Choose SMTP.** `node scripts/verify-dashboard.mjs click --role button --name "SMTP"`. The
  **SMTP server**, **Message** and **Test and save** panels appear.
- **Fill the server.** Fill each field with `fill --selector <css> --value <text>`: `#email-smtp-host`
  with `127.0.0.1`, `#email-smtp-port` with `2525`, `#email-smtp-sender` with
  `artiflow@example.test` and `#email-test-recipient` with `it@example.test`.
- **Turn encryption and login off.** The two **None** buttons share a name, so use
  `click --selector '[aria-label="Connection security"] button:last-child'` and
  `click --selector '[aria-label="Authentication"] button:last-child'`. An alert says the connection is
  not encrypted.
- **Save.** `node scripts/verify-dashboard.mjs click --role button --name "Save and send test email"`.
  The page reads `Saved. SMTP accepted the test email to it@example.test` and the server holds one
  message.
- **Confirm it is stored.** `node scripts/verify-dashboard.mjs goto /admin/email`. **Saved
  configuration** shows `Enabled`, `SMTP` and `Revision 1`.
- **See a failed test.** Fill `#email-smtp-port` with `2526`, where nothing listens, fill
  `#email-test-recipient` again and save. An alert names the host and port and ends with
  `Nothing was saved.`; reloading shows port `2525`.
- **Issue an invitation.** At `/admin/invitations`, fill the address and issue it. The page reads
  `Invitation email sent to` that address and still shows the link once.
- **Disable delivery.** At `/admin/email`,
  `node scripts/verify-dashboard.mjs click --role button --name "Disabled"`. **Delivering now** reads
  `Disabled`, and a new invitation shows its link with no delivery message.

## Gotchas

- Never point a run at a real provider: the test email and every invitation would be sent.
- The save can take about 20 seconds when the server does not answer. Wait for the message under the
  button before judging the result.
- Test addresses clear on reload; the rest of an unsaved draft does too.
- Revoke the invitations the run issued and leave delivery disabled when you finish.
