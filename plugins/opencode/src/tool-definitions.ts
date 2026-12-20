import { ARTIFACT_KINDS } from "@artiflow/domain/kinds";
import {
  commentAnchorJsonSchema,
  docV2ApplyInputSchema,
  docV2ReadInputSchema,
  documentApplyInputSchema,
  generationGetInputSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
  sceneApplyInputSchema,
  sceneOutlineInputSchema,
  sceneReadInputSchema,
} from "@artiflow/plugin-core/tools";

export interface ToolDefinition {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required: string[];
}

const string = { type: "string" };
const lines = { type: "array", items: { type: "string" } };
const newLines = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 1000 };
const writeKind = { type: "string", enum: [...ARTIFACT_KINDS] };

const lineOps = {
  type: "array",
  minItems: 1,
  maxItems: 50,
  items: {
    oneOf: [
      {
        type: "object",
        properties: {
          op: { type: "string", enum: ["replace"] },
          from: { type: "number", minimum: 1 },
          to: { type: "number", minimum: 1 },
          expect: lines,
          text: newLines,
        },
        required: ["op", "from", "to", "text"],
      },
      {
        type: "object",
        properties: {
          op: { type: "string", enum: ["insert"] },
          after: { type: "number", minimum: 0 },
          text: newLines,
        },
        required: ["op", "after", "text"],
      },
      {
        type: "object",
        properties: {
          op: { type: "string", enum: ["delete"] },
          from: { type: "number", minimum: 1 },
          to: { type: "number", minimum: 1 },
          expect: lines,
        },
        required: ["op", "from", "to"],
      },
    ],
  },
};

export const toolDefinitions: ToolDefinition[] = [
  {
    name: "get",
    description: "Read one Artiflow revision as base64 (current or pinned).",
    properties: { artifactId: string, revisionId: string },
    required: ["artifactId"],
  },
  {
    name: "get_markdown",
    description: "Read an Artiflow markdown document as numbered lines, optionally from/to.",
    properties: { artifactId: string, from: { type: "number" }, to: { type: "number" } },
    required: ["artifactId"],
  },
  {
    name: "edit_lines",
    description:
      "Bounded line edits on one owned markdown artifact: ops replace/insert/delete with 1-indexed inclusive ranges, applied in order and committed as one new revision. expectedRevisionId is required; each op may carry expect (the exact current lines) or the call refuses with the live window. A stale pointer returns concurrent_edit with currentRevisionId — re-read with get_markdown and retry once with that fresh pointer, never blind-retry or overwrite.",
    properties: { artifactId: string, expectedRevisionId: string, ops: lineOps },
    required: ["artifactId", "expectedRevisionId", "ops"],
  },
  {
    name: "list_comments",
    description:
      "Read-only listing of an owned markdown document's comment threads: roots with ordered nested replies, plus source anchors, quotes and resolution timestamps. Creates no revisions. Results reflect the latest document state, so anchors and quotes can be stale after edits — treat ambiguity as uncertainty, do not guess.",
    properties: { artifactId: string },
    required: ["artifactId"],
  },
  {
    name: "resolve_link",
    description:
      "Turn a viewer link a person pasted back into a usable reference: the artifact, the revision it pins, and the artboard and page it names, with their names. Accepts the absolute viewer URL or the /artifact/<id> path with its revision, frame, page, view and width query. A link whose artboard, page or revision no longer exists answers with missing set to artboard or page and opens nothing in its place. Refusals keep the instance's typed form: invalid_link with blank, too_long, not_a_link, not_an_artifact_link, invalid_artifact_id or invalid_revision_id; not_found with link_target_not_visible or revision_not_found; gone; unreadable_scene. Read-only, and the inverse of viewer_url.",
    properties: { link: { type: "string", minLength: 1, maxLength: 2000 } },
    required: ["link"],
  },
  {
    name: "write",
    description:
      "Inline write for small payloads; use write_file for large HTML/markdown (model output-token limit). Optional kind html/markdown/canvas/deck and title. For a NEW markdown document or canvas of any size, start with generation_start first: it is the required primary creation path; write remains for Pages, decks, imports and legacy whole-document revisions. To update an existing artifact pass artifactId together with expectedRevisionId; a stale expectedRevisionId refuses with concurrent_commit or concurrent_edit and currentRevisionId instead of overwriting. Instance validation and typed errors are returned unchanged.",
    properties: { text: string, kind: string, title: string, artifactId: string, expectedRevisionId: string },
    required: ["text"],
  },
  {
    name: "write_file",
    description:
      "Inline `write` for small payloads; write large HTML/markdown to a file with normal file tools first, then call write_file — tool arguments cannot carry very large payloads (model output-token limit). Reads a local UTF-8 file; relative paths resolve against process.cwd(). .md/.markdown default to markdown, otherwise html; kind overrides. For a NEW markdown document or canvas of any size, start with generation_start first; write_file remains for Pages, decks, imports and legacy whole-document revisions, not the creation path for new Docs or Designs. artifactId is only used together with expectedRevisionId, which must be the current revision. File-not-found and invalid-UTF-8 errors do not submit a write.",
    properties: { path: string, kind: writeKind, title: string, artifactId: string, expectedRevisionId: string },
    required: ["path"],
  },
  {
    name: "generation_start",
    description:
      "Start a progressive generation session for a NEW markdown document or canvas: the required primary first creation for a new Doc or Design as soon as title and kind are known, before drafting, researching or waiting for a plan (Pages, decks, imports and existing revisions do not use it). Creates the artifact, its first revision, the draft at sequence 0 and a plan of pending single-use reservations. outline (labels, optional canvas placement { pageId?, x, y, w, h }) creates placeholder blocks or frame ids when the sections or screens are already known; omit outline while unknown and never send []. kind defaults to markdown. Returns artifactId, sessionId, draftSeq (the baseSeq document_apply or scene_apply takes), reservations and url when the viewer origin is configured; for this successful new start the plugin opens that link itself right away (integrated viewer panel in Desktop, system browser when headless) and never delegates opening to you, so keep delivering and never open the link yourself. idempotencyKey is required and makes retries safe: the same key and payload answers the same artifact and session, a different payload refuses with request_payload_mismatch. Read howto topic progressive before the first call.",
    properties: generationStartInputSchema.properties,
    required: generationStartInputSchema.required,
  },
  {
    name: "generation_get",
    description:
      "Read one generation session of an owned artifact and return its snapshot: status, activity, currentIntent, progressSeq, shareableSeq, reservations with state and placement, draftSeq and url. Reading reconciles pending markdown reservations whose placeholder a person deleted or edited, marking them withdrawn. Requires artifactId; tabId is optional and defaults to main. Read-only, creates no revision: use it only to recover when a reply was lost or to reconcile withdrawn reservations, never to re-read delivered content. The flow and the call model are in howto topic progressive.",
    properties: generationGetInputSchema.properties,
    required: generationGetInputSchema.required,
  },
  {
    name: "generation_update",
    description:
      "Update one generation session of an owned artifact with one atomic mutation: activity working|idle, intent set or clear (a reservationId must name a live pending reservation), append new pending reservations as sections or screens become known, withdraw pending reservations, or the lifecycle actions cancel, fail, complete and resume. Requires artifactId; tabId and sessionId are optional and sessionId must match. idempotencyKey makes retries safe: the same key and payload replays without advancing sequences, a different payload refuses with request_payload_mismatch; expectedProgressSeq refuses with a retryable progress_seq_mismatch and currentProgressSeq. Control calls are optional: nextIntent and close travel with the delivery batch, so do not call this per section; append is how the plan grows when outline was omitted. Read howto topic progressive.",
    properties: generationUpdateInputSchema.properties,
    required: generationUpdateInputSchema.required,
  },
  {
    name: "document_apply",
    description:
      "Apply one atomic batch of typed document operations to an owned markdown document: replace_text, insert_text, delete_range, append_blocks, replace_document, replace_block, insert_blocks, delete_block and move_block, guarded by ifHash and ifRev. baseSeq is the sequence you read; a stale baseSeq refuses with concurrent_edit and currentSeq, and idempotencyKey makes the same batch replay instead of applying twice. When the document holds an active generation session include generation: { sessionId, nextIntent?, close? }: only replace_block operations on distinct live pending reservation block ids are accepted, each reservation completes once, nextIntent and close travel in this request and the reply adds stored plus generation with completedReservationIds and remaining. A refused batch writes nothing and names unavailable and remaining; omit a withdrawn reservation and retry only the pending ones without recreating or renaming. Deliver each section as soon as it is ready, in a batch of one or several ready reservations (for example 1+2+1); never hold ready sections back for one giant final batch. Read howto topic documents and progressive.",
    properties: documentApplyInputSchema.properties,
    required: documentApplyInputSchema.required,
  },
  {
    name: "document_v2_read",
    description:
      "Read one owned Docs v2 draft selectively by tab: outline mode by default, nodes by nodeIds, heading section, ordinal range and pagination with subtree guards, or an explicit Markdown projection with its declared losses. Returns compact structured entries with version, sequence and digest. v1 drafts refuse with validation/version_mismatch and unknown versions with validation/unsupported_document_version; v1 documents keep get_markdown and edit_lines. Read-only. Read howto topic structured-docs.",
    properties: docV2ReadInputSchema.properties,
    required: docV2ReadInputSchema.required,
  },
  {
    name: "document_v2_apply",
    description:
      "Apply one atomic batch of granular Docs v2 operations against baseSeq and idempotencyKey: JSON Doc v2 operations plus insert_markdown and replace_markdown converted through B7. set_attrs is partial and preserves omitted attributes and the nodeId under a fresh subtree guard. Returns compact sequence, digest, replay and markdown losses; a stale baseSeq refuses with concurrent_edit and currentSeq, and a stale guard with guard_mismatch. When the artifact has an active Docs v2 progressive generation session include generation: { sessionId, nextIntent?, close? }: only replace_markdown or replace_node operations on distinct live pending reservation node ids are accepted, alone or grouped; closing withdraws and cleans pending placeholders and no pending reservation or private note is public. Requires an authorized room write transport; when none is configured it refuses with unavailable/doc_v2_write_transport_required and writes nothing. Read howto topic structured-docs.",
    properties: docV2ApplyInputSchema.properties,
    required: docV2ApplyInputSchema.required,
  },
  {
    name: "add_comment",
    description:
      "Comment on one owned artifact at a discriminated anchor: markdown accepts { kind: 'text-range', startLine, startCol, endLine, endCol, quotedText } with 1-indexed UTF-16 columns, end-exclusive, and quotedText matching the CURRENT source exactly, or { kind: 'block', blockId, offset, quotedText } with offset counted inside that block's own content; html accepts { kind: 'element', ... } and { kind: 'page-point', ... }; a canvas accepts { kind: 'board-point', ... }, { kind: 'artboard-point', ... } and { kind: 'interior-point', frameId, nodeId, tag, digest, point } for an element inside a live artboard; a deck accepts { kind: 'slide-point', ... } and { kind: 'artboard-point', ... } for an HTML slide. The plugin reads the document revision immediately before posting it as expectedRevisionId, so a concurrent edit refuses with revision_conflict and writes nothing. Nonblank body, at most 4000 characters; the quote at most 2000. Refusals keep the instance's typed form: validation, anchor_mismatch, unknown_block, unsupported_anchor_kind, unknown_node, unknown_frame, too_large, not_found, gone and wrong_kind. Commenting needs comments:write, so a connection that never granted it is asked to reauthorize once instead of reusing an old token.",
    properties: { artifactId: string, anchor: commentAnchorJsonSchema, body: string },
    required: ["artifactId", "anchor", "body"],
  },
  {
    name: "reply_comment",
    description:
      "Reply to a root comment on one owned artifact. The reply inherits the root's anchor and quote even when the quote is now stale, because a thread is about the text it was opened on; it creates no revision. Replying to a reply refuses with nested_reply, an unknown or foreign commentId with comment_not_found, and a non-uuid with not_found. Requires comments:write.",
    properties: { artifactId: string, commentId: string, body: string },
    required: ["artifactId", "commentId", "body"],
  },
  {
    name: "resolve_comment",
    description:
      "Mark a root comment thread on one owned artifact as resolved by setting its resolvedAt timestamp. A reply refuses with root_required; an unknown or foreign id with comment_not_found. Requires comments:write.",
    properties: { artifactId: string, commentId: string },
    required: ["artifactId", "commentId"],
  },
  {
    name: "unresolve_comment",
    description:
      "Reopen a resolved root comment thread on one owned artifact by clearing its resolvedAt timestamp. A reply refuses with root_required; an unknown or foreign id with comment_not_found. Requires comments:write.",
    properties: { artifactId: string, commentId: string },
    required: ["artifactId", "commentId"],
  },
  {
    name: "scene_outline",
    description:
      "Frame index of one owned canvas artifact: frame ids, names, geometry and node counts, plus the loose canvas-level node count. Read-only; it creates no revision and no scene state.",
    properties: sceneOutlineInputSchema.properties,
    required: sceneOutlineInputSchema.required,
  },
  {
    name: "scene_system",
    description:
      "Read one owned Design's design system: the colour, font-size and spacing tokens with the values they resolve to, the CSS variables the sealed bridge declares inside every artboard, and each named component with the element locators and styles it applies plus the ids and names of the artboards that apply it, so a change to the common definition can be judged before it is made. Read-only: no revision is created and the draft sequence does not move. A Design with no system answers empty lists and an empty css string; any artifact kind that is not a canvas refuses with wrong_kind.",
    properties: { artifactId: string },
    required: ["artifactId"],
  },
  {
    name: "scene_read",
    description:
      "Read one frame of an owned canvas by frameId, or the canvas-level nodes when no frame is given; optional nodeIds narrows the reply to those nodes. includeHtml answers the inline HTML of an artboard; includeElements answers its element tree instead — the node ids an element edit addresses, each with its tag, text, attributes and content digest, and elementId narrows that to one subtree. Read-only; it creates no revision. A window over the read caps refuses with too_large; an id the scene does not hold refuses with unknown_frame or unknown_node.",
    properties: sceneReadInputSchema.properties,
    required: sceneReadInputSchema.required,
  },
  {
    name: "scene_apply",
    description:
      "One atomic batch of canvas operations against baseSeq: add/update/remove frames, nodes, canvas nodes, design pages, the guides spec and the per-frame lock, or replace_scene. edit_artboard edits the elements inside one inline artboard by the node ids scene_read reports, with the htmlSha256 it read as htmlDigest, and stores the HTML the editor's own serializer would produce for the same batch; a stale digest refuses with stale_artboard and the currentHtmlDigest, a failing element operation with invalid_artboard_operation, and a locked artboard with frame_locked. idempotencyKey makes a retried batch replay instead of applying twice. A stale baseSeq refuses with concurrent_edit carrying currentSeq — re-read with scene_outline or scene_read and retry once with that fresh sequence, never blind-retry. The reply carries the new sequence with the computed boxes and violations, and a batch publishes as it applies, so publish says published and the person sees the change at once. When this canvas is a NEW Design created through generation_start, include generation: { sessionId, nextIntent?, close? }: only add_frame operations whose frame.id equals a distinct live pending reservation are accepted, honoring its placement, each reservation completes once, nextIntent and close travel in this batch, and the reply adds stored plus generation with completedReservationIds and remaining; a withdrawn or completed reservation refuses the whole batch with unavailable and remaining, so omit it and retry only the pending ones. Deliver each screen as soon as it is ready, in a batch of one or several ready reservations; never hold ready screens back for one giant final batch. The plugin opens the new progressive start link itself and never delegates opening to you, so never open it yourself. Read howto topic scenes and progressive.",
    properties: sceneApplyInputSchema.properties,
    required: sceneApplyInputSchema.required,
  },
];
