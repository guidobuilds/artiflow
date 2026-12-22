---
title: Embed an artifact
description: Show an artifact alone, with a compact bar, for readers who have access.
quadrant: how-to
reader: developer
next:
  link: /docs/developers/limits/
  label: Limits
---

Add `?embed=1` to an artifact link to get the artifact without the full dashboard bar, the comments and
the title menu:

```text
https://artifacts.example.com/artifact/<artifactId>?embed=1
```

The origin is a placeholder. A compact bar keeps an **Open in Artiflow** link.

```html
<iframe
  src="https://artifacts.example.com/artifact/<artifactId>?embed=1"
  title="Release notes"
  width="100%"
  height="600"
></iframe>
```

## Who can see it

Embedding does not grant access. The reader must be the owner or an invited person and must be signed in
to your instance. The session cookie is `SameSite=Lax`, so browsers normally do not send it to a frame on
a different site. Test with the site that will host the frame before relying on it.

A public link ignores `embed` and shows the normal public page. To give access without an account, see
[Share with a public link](/docs/use/public-link/).
