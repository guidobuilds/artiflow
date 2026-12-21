---
routes: ["/", "/edit/$artifactId", "/view/$artifactId"]
---

# Share

Share is the owner's dialog for who can open an artifact: inviting a person by email, reviewing and
removing the people who have access, and managing public deliveries with explicit tabs, live or pinned
scope, preview, downloads, rotation and revocation.

## Sub-features

- `share-invite` invites an email on this server with a view, comment or edit role.
- `share-people` lists the people who have access, changes a role and removes one of them.
- `share-public-on` opens the new delivery panel and creates a named public link with the current tab
  preselected and explicit tab selection.
- `share-delivery-preview` reviews a new or existing delivery as the recipient before or after sharing;
  the preview never creates a link.
- `share-delivery-mode` creates a live link with a visible live notice or a pinned link with a stable
  title, tabs, resources and version; a Docs v2 delivery lists the current version and named history
  versions instead of only the creation revision.
- `share-delivery-multiple` lists several active deliveries, switches between them and edits a
  delivery name or tabs; adding a tab to an existing delivery asks for confirmation first.
- `share-delivery-downloads` keeps downloads off by default and lets the owner turn them on or off;
  a recipient whose delivery allows downloads sees **Download** with Markdown, HTML, plain text, Word
  and PDF formats.
- `share-public-off` rotates or revokes a delivery; rotation invalidates the old address and revocation
  stops access immediately.
- `share-boundary` is the ownership rule the UI reflects: agents publish and revise, people share,
  publish links and delete.

## How to get to it (user POV)

- From the library: `More actions for <title>` then `Share…`.
- From the editor or viewer: the artifact title menu then `Share…`.
- In the dialog: type an email under `Email`, choose a role with `Role for the invitation` and choose
  `Invite`.
- Choose `Create public link` to open the `New delivery` panel, select `Tabs in this delivery`, choose
  `Live link` or `Pinned version`, optionally `Preview as recipient`, then choose `Create link`.
- Choose `Create another delivery` to add a second named delivery; choose a delivery in the
  `Public deliveries` group, then `Edit delivery` or `Preview as recipient`.
- Choose `Allow downloads` to authorize downloads per delivery.
- Choose `Link options` then `Renew link` to rotate the address, or `Turn off this link` to revoke it.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- `Release notes` exists and the owner owns it.
- No public link is on for that artifact before the run.

- **Open the dialog from the library.** Run `node scripts/verify-dashboard.mjs goto /`, then
  `node scripts/verify-dashboard.mjs click --role button --name "More actions for Release notes"`,
  then `node scripts/verify-dashboard.mjs click --role menuitem --name "Share…"`. A dialog named
  `Share “Release notes”` appears.
- **Invite validation.** Run
  `node scripts/verify-dashboard.mjs fill --role textbox --name "Email" --value "not-an-email"`. The
  `Invite` button stays disabled with `Write an email first`. Fill `e2e-reader@example.test` and choose
  `Invite`: the people list shows `e2e-reader@example.test` with combobox
  `Role for e2e-reader@example.test` reading `Can view`.
- **New delivery panel and preview.** Choose `Create public link` with
  `node scripts/verify-dashboard.mjs click --role button --name "Create public link"`. A region named
  `New delivery` appears with `Delivery name`, `Tabs in this delivery`, `Link mode`, `Allow downloads`
  unchecked by default, `Preview as recipient` and `Create link`. Run
  `node scripts/verify-dashboard.mjs fill --selector '[aria-label="New delivery"] input[aria-label="Delivery name"]' --value "Client proposal"`
  and, when another tab exists, check it with
  `node scripts/verify-dashboard.mjs click --selector '[aria-label="New delivery"] label:has-text("Notas") input'`.
  Choose `Preview as recipient` with
  `node scripts/verify-dashboard.mjs click --selector '[aria-label="New delivery"] button:has-text("Preview as recipient")'`.
  The `Recipient preview` frame shows the live notice, only selected tabs and no pending private notes;
  the delivery count does not increase because preview never creates a link.
- **Create the live delivery.** Run
  `node scripts/verify-dashboard.mjs click --selector '[aria-label="New delivery"] button:has-text("Create link")'`.
  A status line reports `Link copied`, the row reads `Anyone with the link can view`, and the active
  delivery shows `Tabs: … · Live link`, `Edit delivery`, `Preview as recipient` and unchecked
  `Allow downloads`. Open the copied URL in a real browser: the reader sees the live notice, the
  selected tabs in `Document tabs`, no excluded tab content, no private notes and no download endpoint
  unless `Allow downloads` is enabled.
- **Pinned delivery.** Choose `Create another delivery`, fill
  `[aria-label="New delivery"] input[aria-label="Delivery name"]`, choose `Pinned version`, pick
  `Version the link stays on`, and preview; the frame shows the pinned notice and the captured title.
  Choose `Create link`. Renaming the document or saving new content changes the live delivery only:
  the pinned delivery keeps its title, content, resources and version until the owner chooses
  `Edit delivery` then `Update pinned version`.
- **Multiple deliveries, edit and downloads.** With two active deliveries, the `Public deliveries`
  group lists both names and `Live` or `Pinned v<n>` mode. Selecting one and choosing `Edit delivery`
  exposes `Delivery name in edit`, tab checkboxes, `Use a pinned version` or `Update pinned version`,
  `Follow latest content`, and `Save delivery`. Adding a tab shows a confirmation before saving; cancel
  and save leave the previous scope intact. Check `Allow downloads` on the selected delivery to make its
  export address answer 200, and uncheck it to return that address to 404.
- **Rotate and revoke.** Open `Link options` and choose `Renew link`, then `Renew`; the copied address is
  new, the previous address answers 404 and the delivery keeps its name, tabs and downloads setting.
  Choose `Turn off this link` then `Turn off`; the address answers 404 immediately. Repeat for every
  remaining delivery; the row returns to `No public link` with `Create public link`.
- **Reader role boundary.** Invite `e2e-reader@example.test` with role `Can view`, sign in as that
  account with `node scripts/verify-dashboard.mjs login --email e2e-reader@example.test --password E2e-reader-password-1`,
  and open `/edit/<artifactId>`. The document content is visible, there is no `Share` button, and
  `/api/artifacts/<id>/links` and `/api/artifacts/<id>/delivery-preview` answer 404.
- **Responsive reading.** At a 390px wide mobile viewport, open the public live link and a non-default
  `?tab=` link. The document tabs wrap horizontally without page overflow, each tab is at least 44px
  tall, the active tab is marked `aria-current="page"`, and the reading column stays within the viewport.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria share-public-link` and
  `node scripts/verify-dashboard.mjs shot share-public-link`, then close the dialog with
  `click --role button --name "Close"`.
- **Entry from the editor.** Open `/edit/<Release notes id>`, choose
  `click --role button --name "Menu: Release notes"` and `click --role menuitem --name "Share…"`. The
  same dialog opens.

## Gotchas

- The public link URL is shown only when it is created and is copied to the clipboard; the same
  browser tab remembers the address across dialog reopenings, while another browser or window needs
  **Renew link**. Capture the copied URL in the evidence file if the proof needs the URL.
- Creating, rotating and turning off links are real mutations: revoke every delivery before finishing so
  the next run starts from `Create public link`, and restore any artifact title or document content you
  changed while testing live versus pinned deliveries.
- A `Pinned` delivery captures the document title at creation or intentional update; a later rename
  changes live deliveries, not the pinned one.
- `Preview as recipient` uses the real public rendering path behind the owner session and never creates
  a link. The preview frame is sandboxed and shows only the selected tabs.
- In the `New delivery` panel, `Allow downloads`, `Show comments to visitors` and `Preview as recipient`
  also exist on the active delivery row; scope selectors with `[aria-label="New delivery"]` while the
  panel is open.
- Inviting an email that has no account on this server is refused; use a fixture address or expect the
  refusal message, and never invite a real person's address.
- `Share…` appears only when the signed-in person has the share capability; a shared-with-me artifact
  shows the owner instead.
- `Rotate link` swaps the link for a new one and invalidates the old URL; to leave no link behind,
  use `Turn off this link`.
