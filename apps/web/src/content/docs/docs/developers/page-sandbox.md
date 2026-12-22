---
title: Page sandbox
description: What a published Page can and cannot do, and the frame sandbox and content security policy that enforce it.
quadrant: reference
reader: developer
next:
  link: /docs/developers/sandbox-engine/
  label: Inside the Page sandbox
---

A Page is one self-contained HTML document. Artiflow stores the bytes exactly as the writer sent them and runs them in a frame with `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`. There is no server-side sanitizer: the sandbox and the content security policy are the security boundary.

## What a Page can do

- Run inline scripts and inline styles.
- Draw charts and layouts with inline SVG and CSS.

## What a Page cannot do

- **No network.** It cannot call an API, load a CDN script or stylesheet, fetch a web font or show a remote image. A Page that depends on one of those renders incomplete.
- **No browser storage or parent access.** Without `allow-same-origin` the frame has an opaque origin, so a script cannot read the parent document or call the dashboard API with its cookies.
- **No forms or popups.** `form-action 'none'` and the sandbox without `allow-forms` or `allow-popups` block them.

## Policy

`VIEWER_CSP` and `DOCUMENT_CSP` are defined in `apps/api/src/viewer/artifact.ts`.

The wrapper policy is:

```text
default-src 'none';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
frame-src 'self';
img-src 'self';
base-uri 'none';
form-action 'none';
connect-src 'self'
```

The document policy used by the HTML document endpoint is the same policy without `frame-src`:

```text
default-src 'none';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self';
base-uri 'none';
form-action 'none';
connect-src 'self'
```

The document policy is inserted as a `<meta http-equiv="content-security-policy">` after a leading doctype when one exists, otherwise at the start of the document. `VIEWER_CSP` applies to the server-rendered wrapper.

Public links render the same Page in the same sandbox. Size limits are in [Limits](/docs/developers/limits/).
