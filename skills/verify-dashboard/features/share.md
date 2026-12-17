---
routes: ["/", "/edit/$artifactId", "/view/$artifactId"]
---

# Share

Share is the owner's dialog for who can open an artifact: inviting a person by email, reviewing and
removing the people who have access, and turning the public link on, rotating it or revoking it.

## Sub-features

- `share-invite` invites an email on this server as a reader.
- `share-people` lists the people who have access and removes one of them.
- `share-public-on` creates a public link and shows its full URL once.
- `share-public-scope` pins the link to the latest publication or to one version.
- `share-public-off` rotates or revokes the public link.
- `share-boundary` is the ownership rule the UI reflects: agents publish and revise, people share,
  publish links and delete.

## How to get to it (user POV)

- From the library: `More actions for <title>` then `Share…`.
- From the editor or viewer: the artifact title menu then `Share…`.
- In the dialog: type an email under `Invite by email` and choose `Share`.
- Choose `Create public link` to turn the link on; choose `Copy URL` or `Dismiss` on the notice.
- Choose `Rotate link` or `Revoke link` to change or remove the link.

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
  `node scripts/verify-dashboard.mjs fill --role textbox --name "Invite by email" --value "not-an-email"`
  and `node scripts/verify-dashboard.mjs click --role button --name "Share"`. An alert reads
  `Enter one valid email address, then try again.` and the people list still says
  `Shared with nobody yet. Only you can read it.`
- **Public link on.** Choose `Create public link`. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Create public link"`. A status region
  appears with the full URL, `Copy URL` and `Dismiss`; `Copy URL` is proof the link exists now.
- **Proof.** Run `node scripts/verify-dashboard.mjs aria share-public-link` and
  `node scripts/verify-dashboard.mjs shot share-public-link`. Dismiss the notice afterwards with
  `click --role button --name "Dismiss"`.
- **Public link off.** Choose `Revoke link`. Run
  `node scripts/verify-dashboard.mjs click --role button --name "Revoke link"`. The dialog returns to
  `Create public link`, which is the state the next run expects.
- **Entry from the editor.** Open `/edit/<Release notes id>`, choose
  `click --role button --name "Release notes"` and `click --role menuitem --name "Share…"`. The same
  dialog opens.

## Gotchas

- The public link URL is shown only when it is created; after that the dialog masks it. Copy it into
  the evidence file if the proof needs the URL.
- Turning the public link on is a real mutation: always revoke it before finishing so the next run
  starts from `Create public link`.
- Inviting an email that has no account on this server is refused; use a fixture address or expect
  the refusal message, and never invite a real person's address.
- `Share…` appears only when the signed-in person has the share capability; a shared-with-me artifact
  shows the owner instead.
- `Rotate link` swaps the link for a new one and invalidates the old URL; to leave no link behind,
  use `Revoke link`.
