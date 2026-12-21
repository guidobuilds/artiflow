---
routes: ["/"]
---

# Internal notifications

The library sidebar carries a **Notifications** entry. It counts unread activity for the signed-in
person, opens a panel of groups ordered newest first, and marks a group or the whole panel read with
a state that survives a page reload.

## Sub-features

- `notifications-badge` shows the unread count on the Notifications entry and hides it at zero.
- `notifications-panel` opens the panel of groups with artifact title, actor, channel and kinds.
- `notifications-grouping` collapses the activity of one intervention into one group with its count.
- `notifications-read` marks one group or every group read, and keeps it read after reload.

## How to get to it (user POV)

- On the library home (`/`), choose **Notifications** in the sidebar.
- When something is unread, the entry shows the count beside its name.
- Inside the panel, choose an artifact title to open the artifact, **Mark as read** on one group, or
  **Mark all as read** for the whole panel.
- Choose **Close notifications** or press Escape to close the panel.

## Driving it with verify-dashboard

Preconditions:

- Doctor reports `ok` and the driver is signed in as the owner.
- The owner has at least one unread notification, for example a comment mention or assignment an
  agent recorded on a seeded artifact.

- **Open the inbox.** Run `node scripts/verify-dashboard.mjs goto /`, then
  `node scripts/verify-dashboard.mjs click --role button --name "Notifications"`. The
  `Notifications` dialog opens and lists each group with its artifact title and summary.
- **Capture the state.** Run `node scripts/verify-dashboard.mjs aria notifications-panel` and
  `node scripts/verify-dashboard.mjs shot notifications-panel`, then
  `node scripts/verify-dashboard.mjs text --selector '[data-notification-group]'`. The group shows
  the artifact title, the actor with its channel and the event count.
- **Mark it read.** Run
  `node scripts/verify-dashboard.mjs click --role button --name "Mark all as read"`. The count on
  the Notifications entry reaches zero and the group reads `Read`.
- **Prove it persisted.** Run `node scripts/verify-dashboard.mjs goto /`, open Notifications again
  and read the group: it still says `Read` and the entry shows no count.

## Gotchas

- The panel lists only the signed-in person's notifications. If the owner has none, seed activity for
  the owner instead of reading the panel as empty.
- Revoking a share removes that artifact's notifications on the next load; reload before asserting a
  group disappeared.
- The entry leaves the shell entirely when there is no signed-in user, so a missing entry means the
  driver session expired: run `node scripts/verify-dashboard.mjs login`.
