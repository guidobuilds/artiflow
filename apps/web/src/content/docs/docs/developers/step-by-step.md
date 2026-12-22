---
title: Create step by step
description: How an agent builds a new Doc or Design one section or screen at a time with a generation session.
quadrant: explanation
reader: developer
next:
  link: /docs/developers/docs-format/
  label: Docs content format
---

A generation session creates the artifact first and then fills it in, so the person watching sees each
section or screen arrive under one link. It applies only to new Docs and Designs.

## The session tools

`artifact_generation_start`, `artifact_generation_get` and `artifact_generation_update` drive the
required primary creation of a new Doc (kind `doc`, the default) or Design (kind `canvas`). They work from one session plan, and they are the first creation call for such an artifact as soon as its title and
kind are known, before drafting, researching or waiting for a plan. `artifact_generation_start`
creates the artifact, its first valid revision, the draft at sequence 0 and pending reservations from
`title`, `kind`, a required `idempotencyKey` and an optional `outline` of up to 20 labels with optional
canvas `placement` rectangles. Omit `outline` while the sections or screens are unknown; never send
`outline: []`, which refuses with `outline_is_empty`. It returns the session snapshot, `draftSeq` as
the `baseSeq` `document_apply` or `scene_apply` takes, and `url` when the viewer origin is configured.
`artifact_generation_update` applies one atomic mutation with `idempotencyKey` and optional
`expectedProgressSeq`: `activity`, `intent`, `append`, `withdraw`, `cancel`, `fail`, `complete` or
`resume`. `append` grows the plan later when sections or screens become known after an outline was
omitted or the scope grows. `append` can also advance the draft, so use the latest `draftSeq` from the
update reply (or `artifact_generation_get`) as `baseSeq` for the next delivery. `progressSeq` advances
once per semantic mutation and `shareableSeq` only when the confirmed shareable view changes.
`artifact_generation_get` reads the session by `artifactId` or `sessionId` (exactly one) and reconciles
pending Doc reservations whose placeholder node was deleted or consumed by a person, marking them
withdrawn persistently and dropping only those placeholders from the confirmed shareable view; it
recovers a lost reply or reconciles withdrawals and is never used to re-read delivered content.

Once a generation session exists for an artifact and tab, `document_apply` and `scene_apply` require a
`generation` block with that `sessionId`. Doc delivery accepts only `replace_markdown` or
`replace_node` operations on distinct live pending reservation node ids; canvas delivery accepts only
`add_frame` operations whose frame id is exactly one distinct pending canvas reservation, honoring its
planned placement. Deliver each section or screen as soon as it is ready, on the same artifact, in a
batch of one ready reservation or several that became ready together (for example 1+2+1). A batch
marks its reservations `completed`, optionally sets or clears `nextIntent`, optionally closes the
session, updates the confirmed shareable view without publishing the historical revision, and returns
`stored: true` plus `generation: { ...snapshot, contentSeq, completedReservationIds, remaining }`. A
refused batch writes nothing and carries `unavailable`, `remaining` and the session snapshot;
replaying the same `idempotencyKey` and payload returns `replayed: true` without writing or advancing
sequences. Leave delivered content and the person's edits alone, never revert them and never recreate
or rename a withdrawn reservation; omit it and retry only the pending ids.

The flow applies only to a new Doc or canvas. Pages, decks, existing revisions, existing artifacts and
imports keep their existing paths (`artifact_write` for Pages and decks, `document_create` for Doc
imports, and the document or scene tools for existing artifacts), and a generation session never
rewrites, renames or prototypes an existing artifact.

Descriptions and `howto` carry the flow, so a client with no skill installed discovers it from the
tools themselves: `artifact_generation_start` names the canonical viewer link, the required
`idempotencyKey`, optional `outline` and the progressive topic; `document_apply` and `scene_apply`
name the `generation` block and partial delivery; and `howto` topic `progressive` holds the
single-use placeholder rules, append, close, recovery and the new-start link opening rule. The agent
starts first with `title`, `kind` and the required `idempotencyKey` as soon as title and kind are
known, delivers each pending reservation as soon as its section or screen is ready, never touches
delivered content or a person's edits, and closes on the last batch with `close: true`. The confirmed
shareable view advances once per batch: readers see a delivered section or frame appear when its
batch lands, presence and activity come from the live routes, and a generation batch never publishes
the historical revision.

## What a person sees

A Doc placeholder is an editable planned block with a `[!pending] <label>` marker, and its node id is
the reservation id. The editor draws it as a card with a `Planned: <label>` badge, which reads
`Agent is writing: <label>` on the one being written. A placeholder is filled once or not at all: if a person deletes or edits it, the
reservation is withdrawn and never overwritten. Pending reservations never reach public links, the
public API, events or downloads. Closing the generation removes the remaining placeholders.

A text a person wrote into an undelivered placeholder stays out of the public view until an authorized
publication. A correction to an already delivered block appears live, and splitting or joining blocks
never makes a private part public.
