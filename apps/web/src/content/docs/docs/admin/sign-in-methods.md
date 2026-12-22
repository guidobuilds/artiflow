---
title: Choose how people sign in
description: Turn password, Google and GitHub sign-in on or off, and set what a password must contain.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/google-github/
  label: Add Google or GitHub sign-in
---

Browser only.

You decide which buttons and forms people see when they sign in. Open your account menu, choose
**Administration**, then **Sign-in methods**.

:::caution
You can turn off every method and save. After that nobody can sign in, and no server command turns a
method back on. Before you turn one off, check in a private window that you can sign in another way.
Keep your current window open while you do.
:::

## Turn methods on or off

1. Set **Email and password sign-in**, **Google sign-in** and **GitHub sign-in** as you want them.
   Google and GitHub need some setup first, see
   [Add Google or GitHub sign-in](/docs/admin/google-github/).
2. Choose **Save access methods**.

The change applies right away, without a restart. To check it, open your Artiflow address in a private
window and look at the sign-in page.

To use your company's identity provider instead, see
[Set up single sign-on](/docs/admin/single-sign-on/). While single sign-on is enabled, the usual
password form and social buttons are replaced by one button.

## Set password rules

Open **Administration > Password policy**, change the rules and choose **Save password policy**.

| Rule             | Default | You can set |
| ---------------- | ------- | ----------- |
| Minimum length   | 12      | 8 to 128    |
| Uppercase letter | On      | On or off   |
| Lowercase letter | On      | On or off   |
| Number           | On      | On or off   |
| Symbol           | On      | On or off   |

Passwords can be up to 128 characters. The rules apply when someone joins, resets a password or
changes it, and the person sees them before choosing one. Existing passwords keep working, and nobody
is forced to reset.
