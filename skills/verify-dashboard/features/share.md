---
routes: ["/", "/edit/$artifactId", "/view/$artifactId"]
---

# Share

Share is the owner's window for who can open an artifact. Its first view says who has access now, lists
the people and lists the public links. Creating a link, managing one link and every confirmation replace
that view and have `Back`.

## Sub-features

- `share-summary` says who can open the artifact in one sentence, and never guesses while access loads
  or when it cannot be read.
- `share-invite` invites an email on this server with a view, comment or edit role.
- `share-people` lists the people who have access, changes a role and removes one of them after a
  confirmation.
- `share-public-on` creates a public link from a summary of what recipients see, with the open tab
  preselected, live content, downloads off and comments hidden.
- `share-link-customize` changes tabs, live or pinned content, downloads, comments and the link name
  before the link exists; choices are kept between the summary and `Customize`.
- `share-link-preview` opens the recipient view in a dialog with the settings on screen, saved or not;
  it never creates or changes a link.
- `share-link-manage` lists several links, and edits one link in a form with one `Save changes`.
- `share-link-downloads` keeps downloads off by default and only offers them for a Doc; a recipient
  whose link allows them sees **Download** with Markdown, HTML, plain text, Word and PDF formats.
- `share-public-off` renews an address or turns a link off; both stop the old address immediately.
- `share-boundary` is the ownership rule the UI reflects: only the owner sees Share.

## How to get to it (user POV)

- From the library: `More actions for <title>` then `Share…`.
- From the editor or viewer: the `Share` button, or the artifact title menu then `Share…`. On a narrow
  Doc, only the title menu has it.
- Type an email under `Email`, choose a role with `Role for the invitation` and choose `Invite`.
- Choose `Create link`, check the summary, optionally `Customize` or `Preview as recipient`, then choose
  `Create link` again.
- Choose `Open <link name>` to change, renew or turn off one link. A link without a name is named after
  its tabs, or `Public link` when the artifact has no tabs.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- `Release notes` exists and the owner owns it.
- No public link is on for that artifact before the run.

- **Open the window from the library.** Run `node scripts/verify-dashboard.mjs goto /`, then
  `node scripts/verify-dashboard.mjs click --role button --name "More actions for Release notes"`,
  then `node scripts/verify-dashboard.mjs click --role menuitem --name "Share…"`. A dialog named
  `Share “Release notes”` appears with `Only you can open this`.
- **Invite.** Run
  `node scripts/verify-dashboard.mjs fill --role textbox --name "Email" --value "not-an-email"` and
  choose `Invite`: `Enter a complete email address.` appears and the text stays. Fill
  `e2e-reader@example.test` and choose `Invite`: a notice says the person now has access, the summary
  reads `You and 1 person can open this`, and the list shows combobox
  `Role for e2e-reader@example.test` reading `Can view`.
- **Create a live link.** Choose `Create link`. The view `Create public link` lists `Tabs shown`,
  `Content` as `Live, including unpublished edits`, `Downloads` `Off` and `Comments` `Hidden`. Choose
  `Create link`: the title reads `Link created and copied` and `Link address` holds the address. Open it
  signed out: the reader sees the live notice and the selected tabs only. Choose `Done`: the summary
  reads `Anyone with the link can view`.
- **Customize and preview.** Choose `Create link`, then `Customize`. `Tabs shown`, `Content`,
  `Allow downloads`, `Show comments` and `Link name` appear. Choose `Pinned`: `Show comments` turns off
  and says `Not available on a pinned link`. Choose `Preview as recipient`: the dialog says in words what
  people see and its `Recipient preview` frame shows it. When the preview includes comments, the sentence
  adds `Comments load on the public page, not in this preview.` `Back to link settings` returns to the same
  button. `Use defaults` restores the defaults.
- **Manage a link.** Choose `Open <link name>`. `Save changes` stays disabled until something differs,
  and is disabled again when the change is undone. Adding a tab asks for confirmation. Press Escape with
  unsaved changes: `Discard changes?` offers `Keep editing` and `Discard`.
- **Address hidden.** Open Share in another browser tab: the link says `Address hidden`, and opening it
  offers `Create another link` first and `Renew address` second.
- **Renew and turn off.** Choose `Renew address` twice; the new address is copied and the previous one
  shows `This link was turned off`. Open the link again, choose `Turn off link` and confirm; the address
  stops at once. Repeat for every link until the section reads `No public link`.
- **Reader role boundary.** Invite `e2e-reader@example.test` with role `Can view`, sign in as that
  account with `node scripts/verify-dashboard.mjs login --email e2e-reader@example.test --password E2e-reader-password-1`,
  and open `/edit/<artifactId>`. The document content is visible, there is no `Share` button (the same is true for `Can comment` and `Can edit`), and
  `/api/artifacts/<id>/links` and `/api/artifacts/<id>/delivery-preview` answer 404.
- **Responsive reading.** At a 390px wide mobile viewport, open the public live link and a non-default
  `?tab=` link. The document tabs wrap horizontally without page overflow, each tab is at least 44px
  tall, the active tab is marked `aria-current="page"`, and the reading column stays within the viewport.
- **Small screens.** At 390 px and 320 px wide, open Share from the title menu of a Doc. It is a sheet at
  the bottom with a fixed title and footer, and every control is at least 44 px tall. Below 360 px the
  role and `Invite` are on a second line. Focus starts on the title, not on `Email`.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria share-public-link` and
  `node scripts/verify-dashboard.mjs shot share-public-link`, then close the dialog with
  `click --role button --name "Close"`.
- **Entry from the editor.** Open `/edit/<Release notes id>`, choose
  `click --role button --name "Menu: Release notes"` and `click --role menuitem --name "Share…"`. The
  same dialog opens.

## Gotchas

- The address is shown only when a link is created or renewed. The same browser tab remembers it; another
  tab or browser shows `Address hidden`. Capture the address in the evidence file if the proof needs it.
- Creating, renewing and turning off links are real changes: turn off every link before finishing so the
  next run starts from `No public link`.
- Renewing replaces the link with a new one, so its id changes.
- Pinning the current version of a Doc publishes its draft when the link is created or saved, not before.
- A pinned link captures the title when it is created or its version changes; a later rename only shows
  on live links.
- The preview uses the real public rendering behind the owner session, but it does not draw the
  `Download` control; the sentence above the frame says whether downloads are on.
- With many people the Share body scrolls; the title and Close stay fixed, and Create link is reachable
  by scrolling or by Tab from the last person.
- `Create link` is the name of the button on the first view and of the one that creates the link.
- Inviting an email that has no account on this server is refused; use a fixture address, never a real
  person's address.
- Share waits while a design is loading, and says so.
