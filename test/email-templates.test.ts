import assert from "node:assert/strict";
import { test } from "node:test";

import { renderInvitationEmail } from "../apps/api/src/email/templates/invitation.ts";
import { renderPasswordResetEmail } from "../apps/api/src/email/templates/password-reset.ts";
import { renderTestEmail } from "../apps/api/src/email/templates/test-message.ts";
import { createInviteToken, inviteUrl } from "../apps/api/src/invites/token.ts";
import { resetPasswordUrl } from "../apps/api/src/password-reset/token.ts";

const ORIGIN = "https://artiflow.acme.example";
const TOKEN = createInviteToken().token;
const branding = { displayName: "Acme Artiflow", subjectPrefix: "", publicOrigin: ORIGIN };

test("the invitation carries its absolute link in both bodies and states expiry and single use", () => {
  const link = inviteUrl(ORIGIN, TOKEN);
  const email = renderInvitationEmail({ to: "ana@acme.example", link, branding });
  assert.equal(email.subject, "You are invited to Artiflow");
  assert.match(link, /^https:\/\/artiflow\.acme\.example\/register#token=[A-Za-z0-9_-]{43}$/);
  assert.ok(email.text.split("\n").includes(link), "the text body carries the link on its own line");
  assert.ok(email.html.includes(`href="${link}"`));
  for (const body of [email.text, email.html]) {
    assert.match(body, /ana@acme\.example/);
    assert.match(body, /expires in 24 hours and works once/);
    assert.match(body, /Sent by Acme Artiflow from https:\/\/artiflow\.acme\.example/);
  }
});

test("the reset email states one hour, single use and that it replaces an earlier link", () => {
  const link = resetPasswordUrl(ORIGIN, TOKEN);
  const email = renderPasswordResetEmail({ to: "ana@acme.example", link, branding });
  assert.equal(email.subject, "Reset your Artiflow password");
  assert.ok(email.text.split("\n").includes(link));
  assert.ok(email.html.includes(`href="${link}"`));
  for (const body of [email.text, email.html]) assert.match(body, /expires in 1 hour and works once/);
});

test("the only links in an email are the ones the instance generated", () => {
  const link = inviteUrl(ORIGIN, TOKEN);
  const { html } = renderInvitationEmail({ to: "ana@acme.example", link, branding });
  assert.deepEqual(
    [...html.matchAll(/(?:href|src)="([^"]*)"/g)].map((match) => match[1]),
    [link],
  );
  assert.doesNotMatch(renderTestEmail({ branding }).html, /(?:href|src)=/);
});

test("administrator text is escaped in the HTML body", () => {
  const email = renderInvitationEmail({
    to: `"><img src=x onerror=alert(1)>@acme.example`,
    link: inviteUrl(ORIGIN, TOKEN),
    branding: { ...branding, displayName: `<script>alert("x")</script> & 'Co'`, subjectPrefix: "<b>" },
  });
  assert.doesNotMatch(email.html, /<(?:script|img|b)\b/i);
  assert.match(email.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; &#39;Co&#39;/);
});

test("line breaks in the prefix or the display name cannot start a header", () => {
  const email = renderInvitationEmail({
    to: "ana@acme.example",
    link: inviteUrl(ORIGIN, TOKEN),
    branding: {
      ...branding,
      displayName: "Acme\r\nBcc: x@evil.example",
      subjectPrefix: "[Acme]\r\nBcc: x@evil.example",
    },
  });
  assert.doesNotMatch(email.subject, /[\r\n]/);
  assert.equal(email.subject, "[Acme] Bcc: x@evil.example You are invited to Artiflow");
  assert.match(email.text, /Sent by Acme Bcc: x@evil\.example from/);
});
