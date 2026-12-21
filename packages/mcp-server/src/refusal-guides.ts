import {
  ARTBOARD_RECOVERY_STEP,
  REPLAY_RECOVERY_STEP,
  REVISION_RECOVERY_STEP,
  SEQUENCE_RECOVERY_STEP,
  STALE_BLOCK_RECOVERY_STEP,
  UNKNOWN_BLOCK_RECOVERY_STEP,
} from "./recovery.ts";

export type RefusalGuide = { code: string; meaning: string; when: string; fix: string };

export const REFUSAL_TOPIC_PREFIX = "refusal.";

export const REFUSAL_GUIDES: readonly RefusalGuide[] = [
  {
    code: "invalid_token",
    meaning: "The access token carries no subject, so there is no owner to act for.",
    when: "The request arrived with a token that names nobody.",
    fix: "Send a token minted for a person; nothing server-side can repair this call.",
  },
  {
    code: "insufficient_scope",
    meaning: "The token does not carry the scope this tool needs.",
    when: "A read tool needs artifacts:read, or a write tool needs artifacts:write.",
    fix: "Send a token with the scope the reply names, and retry the same call with it.",
  },
  {
    code: "validation",
    meaning: "An argument the schema accepted is invalid for this operation.",
    when: "A title, digest, name, position or count breaks a rule the operation itself enforces; message names the rule.",
    fix: "Read the message, change only that argument, and resend the whole call.",
  },
  {
    code: "invalid_title",
    meaning: "The title carries no visible character.",
    when: "A creation or a rename sent a title that is blank or only whitespace.",
    fix: "Send a title with at least one non-whitespace character, or omit the title where the tool allows it.",
  },
  {
    code: "invalid_artifact_id",
    meaning: "The artifactId is not a canonical lowercase uuid.",
    when: "The id is uppercase, braced, shortened, or is a path or a title.",
    fix: "Use the id exactly as a creation or a link returned it, and resend the call.",
  },
  {
    code: "not_found",
    meaning: "No artifact, upload, revision, chunk, tab, suggestion or comment with that id is visible to this owner.",
    when: "The id is wrong or truncated, or the row belongs to another owner.",
    fix: "Re-read the id from the call or the list that answered it; a foreign row reads as not_found on purpose.",
  },
  {
    code: "link_target_not_visible",
    meaning: "The viewer link resolves to nothing this person is allowed to open.",
    when: "artifact_resolve_link parsed the link and the row is missing, foreign or soft-deleted, so the answer carries not_found with this reason.",
    fix: "Report it and ask for the link again, and never open a different artifact in its place because the frame or the page no longer exists.",
  },
  {
    code: "gone",
    meaning: "The artifact exists but is soft-deleted.",
    when: "The artifact was deleted after you read it or after the link was made.",
    fix: "Stop here: nothing re-creates a deleted artifact, so ask the person for another one.",
  },
  {
    code: "conflict",
    meaning: "Two calls disagree, or a declaration disagrees with the staged bytes.",
    when: "A declaration, payload, status, kind or storage state contradicts what the upload already holds.",
    fix: "Read the state the reply names, make the call agree with it, and resend that one call.",
  },
  {
    code: "expired",
    meaning: "The staged upload is past its sixty-minute time to live.",
    when: "A commit names an upload that was created more than an hour earlier.",
    fix: "Start a new upload with artifact_start_upload, stage the bytes again, and commit that uploadId.",
  },
  {
    code: "forbidden",
    meaning: "This owner may not act on that row.",
    when: "The upload or chunk belongs to another owner or another session.",
    fix: "Use the uploadId this owner's artifact_start_upload answered and stage the bytes into it.",
  },
  {
    code: "too_large",
    meaning: "A cap this call has to respect is exceeded.",
    when: "Bytes, a read window, one chunk or an asset payload is over its limit; maxBytes is the cap when the server knows it.",
    fix: "Split, downscale or narrow the call until it fits the cap the reply reports.",
  },
  {
    code: "digest_mismatch",
    meaning: "The bytes do not hash to the digest the call declared or the revision records.",
    when: "declaredSha256, a staged chunk or a revision digest disagrees with the bytes the server read.",
    fix: "Re-read the bytes and declare their real sha256; never change the digest alone to match.",
  },
  {
    code: "chunk_unavailable",
    meaning: "A staged chunk is missing or fails its recorded digest.",
    when: "A commit reads a chunk index that was never staged, or whose bytes changed after staging.",
    fix: "Stage that index again with artifact_put_chunk, then resend the commit.",
  },
  {
    code: "concurrent_commit",
    meaning: "The revision pointer moved since you read it.",
    when: "artifact_write or artifact_commit sent an expectedRevisionId that is no longer the current one.",
    fix: REVISION_RECOVERY_STEP,
  },
  {
    code: "concurrent_edit",
    meaning: "The draft sequence or revision moved since you read it, so nothing was written.",
    when: "baseSeq, asOf or a revision you read is no longer the current one.",
    fix: SEQUENCE_RECOVERY_STEP,
  },
  {
    code: "wrong_kind",
    meaning: "The artifact's kind does not take this tool.",
    when: "A document tool met a Page or a Design, a scene tool met a markdown document, or a creation named a kind its write mode cannot serve.",
    fix: "Use the tool family that kind owns, or create the artifact with the kind this work needs.",
  },
  {
    code: "not_valid_utf8_markdown",
    meaning: "The stored bytes cannot be a markdown document.",
    when: "The decoded bytes of a markdown artifact are not valid UTF-8.",
    fix: "Read it with artifact_get and treat the bytes as opaque; do not patch it as a document.",
  },
  {
    code: "storage",
    meaning: "A storage read or write failed on the server, and nothing durable changed.",
    when: "The object store did not answer for the chunk, the commit or the bytes.",
    fix: "Retry that same call once; if it fails again, report it instead of restaging and restaging.",
  },
  {
    code: "error",
    meaning: "An unexpected transaction failure; the message names the state the server could not read.",
    when: "Stored state disagrees with its schema, or a configured store is missing, as tab_store_unavailable.",
    fix: "Retry the call once; if the same message returns, report the artifactId and that message rather than editing around it.",
  },
  {
    code: "expectation_mismatch",
    meaning: "An expect guard did not match the live lines.",
    when: "artifact_edit_lines expected bytes at a line that the document no longer holds.",
    fix: "Read those lines with artifact_get_markdown and rebuild the operation on what it answers.",
  },
  {
    code: "invalid_operation",
    meaning: "One operation of the batch was refused, so the whole batch wrote nothing.",
    when: "A batch names an unknown block, a stale guard, a locked frame or arguments the operation cannot use; opIndex names it and message names the reason.",
    fix: "Fix the operation at opIndex and resend the batch; the reply's guide for that reason explains the one operation.",
  },
  {
    code: "unknown_block",
    meaning: "The blockId is not one live block of this document.",
    when: "A read, a batch or a suggestion names an id the draft no longer holds; nearest lists the live blocks.",
    fix: UNKNOWN_BLOCK_RECOVERY_STEP,
  },
  {
    code: "stale_block",
    meaning: "A guard on that block no longer matches the live block.",
    when: "ifHash or ifRev differs from the current block; currentHash and currentRev report the live values.",
    fix: STALE_BLOCK_RECOVERY_STEP,
  },
  {
    code: "block_index_out_of_sync",
    meaning: "The stored block index and the draft text disagree on the blocks the document holds.",
    when: "A read that resolves block ids found a different number of scanned and indexed blocks, both counted in the reply.",
    fix: "Read the draft as numbered lines with document_read from and to, which needs no block id, edit by line ranges, and report the two counts if they still disagree.",
  },
  {
    code: "nothing_to_publish",
    meaning: "document_publish found no operation waiting to be frozen into a revision.",
    when: "The draft holds nothing pending, or this sequence was published already; message names no_pending_operations.",
    fix: "Apply the change with document_apply first, then publish; nothing was lost by this refusal.",
  },
  {
    code: "no_pending_operations",
    meaning: "The draft has no operation waiting, so a publish had nothing to freeze.",
    when: "This comes as the message of nothing_to_publish.",
    fix: "Apply the change with document_apply, then publish the sequence it answers.",
  },
  {
    code: "request_payload_mismatch",
    meaning: "The idempotencyKey was already used for a different batch.",
    when: "The same key arrives with operations that differ from the ones it stored.",
    fix: REPLAY_RECOVERY_STEP,
  },
  {
    code: "replayed_rejection",
    meaning: "That idempotencyKey stored an earlier rejection of this batch.",
    when: "The same batch is sent again under the key that refused it.",
    fix: REPLAY_RECOVERY_STEP,
  },
  {
    code: "base_sequence_is_stale",
    meaning: "baseSeq is behind the draft.",
    when: "A batch was built on a sequence that another write has already moved past.",
    fix: SEQUENCE_RECOVERY_STEP,
  },
  {
    code: "sequence_taken",
    meaning: "Another write took that sequence first.",
    when: "Two writers stored a change at the same draft sequence.",
    fix: SEQUENCE_RECOVERY_STEP,
  },
  {
    code: "suggestion_is_not_open",
    meaning: "The suggestion is already accepted, rejected or withdrawn.",
    when: "document_decide names a suggestion that was decided before.",
    fix: "Read document_suggestions and act on one whose status is open; a decided suggestion does not change again.",
  },
  {
    code: "stale_suggestion",
    meaning: "The asOf digest sent with the decision is not the suggestion's current one.",
    when: "document_decide sent an asOf that differs from the digest the suggestion now reports.",
    fix: "Read the suggestion again and decide with the asOf it reports, or without asOf.",
  },
  {
    code: "unknown_tab",
    meaning: "tabId is not a tab of this document.",
    when: "A document tool names a tab this document does not hold.",
    fix: "Read document_tabs and use a tabId it answers; omit tabId to address the main tab.",
  },
  {
    code: "tab_exists",
    meaning: "That tabId is already in use on this document.",
    when: "document_tabs with the create action names an id the document already holds.",
    fix: "Create the tab with an id the reply does not list, or rename the existing one instead.",
  },
  {
    code: "tab_position_invalid",
    meaning: "A tab position must be a non-negative integer.",
    when: "A reorder sent a negative, fractional or out-of-range index.",
    fix: "Send an integer between zero and the number of tabs the document holds.",
  },
  {
    code: "tab_name_invalid",
    meaning: "A tab name must be one line of one to one hundred and twenty characters.",
    when: "A create or a rename sent a blank, too long or multiline name.",
    fix: "Send a single-line name inside the cap and resend the call.",
  },
  {
    code: "tab_list_mismatch",
    meaning: "tabIds must name every tab of the document exactly once.",
    when: "A reorder list is missing a tab, repeats one or names an id the document does not hold.",
    fix: "Read document_tabs and send its ids back in the order you want.",
  },
  {
    code: "main_tab_is_fixed",
    meaning: "The main tab cannot be deleted.",
    when: "document_tabs with the delete action names the main tab.",
    fix: "Leave the main tab alone and delete or fold the other tabs into it.",
  },
  {
    code: "last_tab_is_fixed",
    meaning: "A document keeps at least one tab.",
    when: "A delete names the only tab that is left.",
    fix: "Keep one tab: a document with no tab has nowhere to hold its text.",
  },
  {
    code: "invalid_scene",
    meaning: "The stored canvas bytes are not a valid scene.",
    when: "A scene tool opened an artifact whose scene JSON fails the format; path names the failure.",
    fix: "Do not rewrite the scene to repair it: report the artifactId and the path to the person.",
  },
  {
    code: "invalid_guides",
    meaning: "The guides object a scene write carried is not a valid alignment spec.",
    when: "A write or replace_scene sent guides whose kind is not columns, rows or grid, whose count is missing, fractional or over the limit, a negative gutter or margin, or a colour that is not text; property names the field.",
    fix: "Send the guides again with the named property corrected, or omit guides: nothing else in the write is applied.",
  },
  {
    code: "unknown_frame",
    meaning: "The frameId is not a frame of this scene.",
    when: "A scene read or a scene operation names a frame id the scene does not hold.",
    fix: "Read scene_outline and address a frame id it answers.",
  },
  {
    code: "unknown_node",
    meaning: "The nodeId is not in the frame or canvas this call addressed.",
    when: "A scene read or a scene operation names a node id the addressed scope does not hold.",
    fix: "Read scene_read for that frameId, or with no frameId for the canvas, and use a node id it answers.",
  },
  {
    code: "unknown_page",
    meaning: "The page is not a page of this scene.",
    when: "A page operation names a page id the scene does not hold.",
    fix: "Read scene_outline and address a page id it answers.",
  },
  {
    code: "page_not_empty",
    meaning: "The page still holds frames or notes.",
    when: "remove_page names a page that has content on it.",
    fix: "Move or delete what the page holds first, then remove the page.",
  },
  {
    code: "last_page",
    meaning: "A scene cannot lose its last page.",
    when: "remove_page names the only page that is left.",
    fix: "Keep that page, or delete the whole artifact: a scene always holds one page.",
  },
  {
    code: "frame_locked",
    meaning: "The frame is locked, so its content does not change.",
    when: "An operation moves, resizes or removes a locked frame or a node inside it.",
    fix: "Do not force it: ask the person whether the frame should be unlocked, and leave the scene as it is.",
  },
  {
    code: "not_an_artboard",
    meaning: "The frame carries no inline HTML to read or edit.",
    when: "An artboard read or an element edit names a frame whose HTML travels in an artifact revision, or a plain scene frame; message names which.",
    fix: "Address a frame whose source is inlineHtml, or use the scene node operations on that frame.",
  },
  {
    code: "invalid_artboard_html",
    meaning: "The HTML is empty, not UTF-8, or not one complete HTML document.",
    when: "An artboard write or an element edit carries bytes the scene rejects.",
    fix: "Send one complete UTF-8 HTML document in the html field and resend the call.",
  },
  {
    code: "artboard_html_conflict",
    meaning: "The frame carries both inline HTML and a node tree.",
    when: "A frame names an artboard source and scene nodes at the same time.",
    fix: "Choose one: inline HTML or nodes; a frame never holds both.",
  },
  {
    code: "artboard_html_too_large",
    meaning: "One artboard is over its own byte cap.",
    when: "The HTML written into one frame passes the per-artboard limit.",
    fix: "Trim that artboard, moving shared markup into a component, and resend the call.",
  },
  {
    code: "artboard_total_too_large",
    meaning: "The artboards of this scene are over their shared byte cap.",
    when: "The HTML written now pushes the total bytes of the scene's artboards over the limit.",
    fix: "Reduce another artboard or share its markup through a component before adding this one.",
  },
  {
    code: "unsupported_artboard_source",
    meaning: "That artboard's HTML lives in an artifact revision, so it cannot be edited inline.",
    when: "An element edit names a frame whose source is not inlineHtml.",
    fix: "Edit the artifact that holds the HTML, commit a new revision, and read the scene again.",
  },
  {
    code: "invalid_html_digest",
    meaning: "The digest is not sixty-four lowercase hexadecimal characters.",
    when: "htmlDigest or a declared digest is malformed.",
    fix: "Send the digest a read reported, unchanged, and resend the call.",
  },
  {
    code: "stale_artboard",
    meaning: "The artboard HTML changed since you read it, so nothing was written.",
    when: "htmlDigest no longer matches the live artboard; currentHtmlDigest is the digest it holds now.",
    fix: ARTBOARD_RECOVERY_STEP,
  },
  {
    code: "invalid_artboard_operation",
    meaning: "One element operation inside the artboard was refused.",
    when: "The artboard detail names the reason, the position of the operation and the element it addressed.",
    fix: "Fix that one element operation and resend the batch; the guide for the reason it names explains it.",
  },
  {
    code: "invalid_interactivity",
    meaning: "isInteractive must be a boolean, and only on a frame that holds no nodes.",
    when: "An artboard frame asked for interactivity while it carries a node tree.",
    fix: "Drop isInteractive, or clear the nodes of that frame first.",
  },
  {
    code: "invalid_delivery",
    meaning: "The delivery handoff names something the scene cannot mark.",
    when: "A delivery mark points at an element the artboard does not hold.",
    fix: "Read the artboard and mark an element it contains.",
  },
  {
    code: "delivery_start_frame_unmarked",
    meaning: "The start frame of the delivery carries no mark.",
    when: "A delivery names a start frame whose element was never marked.",
    fix: "Mark the element that starts the flow first, then set the delivery.",
  },
  {
    code: "unsupported_anchor_kind",
    meaning: "This artifact kind does not accept that anchor kind.",
    when: "A comment used an anchor the kind does not address: a markdown document takes text-range, block or doc-v2, a Page takes element or page-point, a Design takes board-point, artboard-point or interior-point, and a deck takes slide-point or artboard-point for an HTML slide.",
    fix: "Send the anchor kinds this artifact kind accepts, and the fields the one you picked requires.",
  },
  {
    code: "anchor_mismatch",
    meaning: "The quoted text no longer matches the source it points at.",
    when: "quotedText was not found at the anchor the comment names.",
    fix: "Read the source again and quote the text exactly as it now reads.",
  },
  {
    code: "invalid_anchor",
    meaning: "The anchor fields are malformed or do not fit the target they name.",
    when: "A comment anchor has missing or invalid fields, names the wrong node kind or tab for its targetKind, or carries an image region outside the image.",
    fix: "Read the target with document_v2_read, copy its nodeId and text, and build the anchor shape the comments topic requires.",
  },
  {
    code: "no_current_revision",
    meaning: "The addressed document has no draft or revision to anchor against.",
    when: "A Docs v2 comment names a tab without a current draft, or a root needs a current revision and none exists.",
    fix: "Open the document tab first or read the artifact to confirm it still exists, then place the anchor on the live draft.",
  },
  {
    code: "unknown_mention",
    meaning: "A mentioned account is not an active member of this instance.",
    when: "A comment body or explicit mentionIds names a user id that does not exist, is inactive or is banned.",
    fix: "Mention only an active account id, or remove the mention token and post the comment without it.",
  },
  {
    code: "comment_not_found",
    meaning: "No comment with that id is on this artifact for this owner.",
    when: "A reply, a resolve or a decision names an id the artifact does not hold.",
    fix: "List the threads with artifact_list_comments and use an id it answers.",
  },
  {
    code: "nested_reply",
    meaning: "A reply cannot be replied to.",
    when: "artifact_reply_comment names a reply instead of a root comment.",
    fix: "Reply to the root comment of that thread.",
  },
  {
    code: "reply_is_not_root",
    meaning: "Resolution applies to root comments only.",
    when: "A resolve or a reopen names a reply.",
    fix: "Resolve the root comment of the thread instead.",
  },
  {
    code: "unknown_source",
    meaning: "The anchor names a frame with no artboard source.",
    when: "An artboard-point comment points at a frame whose source is not inline HTML.",
    fix: "Anchor on a frame that carries inline HTML, or comment on the artifact that holds the HTML.",
  },
  {
    code: "source_unavailable",
    meaning: "The source revision this comment is pinned to cannot be read.",
    when: "The pinned revision is missing, or its bytes fail their recorded digest.",
    fix: "Report it: the comment stays as it is, and anchoring on readable bytes needs a new comment.",
  },
  {
    code: "revision_mismatch",
    meaning: "The anchor's revision is not the revision the source is read at.",
    when: "A comment names one revision while the view reads another.",
    fix: "Send the revisionId the view reads, with the digest that revision reports.",
  },
  {
    code: "invalid_request",
    meaning: "The read asked for a shape this tool cannot answer.",
    when: "For example an artboard read that asks for elements without a frameId.",
    fix: "Send only the arguments the described shape of this read allows, and resend the call.",
  },
  {
    code: "unsupported_content_type",
    meaning: "asset_upload got a type that is not a raster image.",
    when: "contentType is not png, jpeg, webp or gif; svg is refused on purpose and message names content_type_not_raster.",
    fix: "Convert the picture to png or jpeg and upload those bytes instead.",
  },
  {
    code: "empty_asset",
    meaning: "The image payload was empty, so nothing was stored.",
    when: "asset_upload decoded zero bytes from contentBase64.",
    fix: "Send the bytes of the image itself; an empty payload is not an artifact.",
  },
  {
    code: "artifact_unavailable",
    meaning: "The asset store failed, so the image was not stored.",
    when: "An asset upload could not write the object; message names asset_storage_failed.",
    fix: "Retry the same upload once; if it fails again, report it instead of shrinking the image.",
  },
  {
    code: "unavailable",
    meaning: "A server capability this call needs is not configured.",
    when: "For example the scene document renderer behind artifact_get_scene.",
    fix: "Report it: this deployment cannot serve that content, and no argument changes that.",
  },
  {
    code: "generation_session_required",
    meaning: "This artifact holds an active generation session, so a batch must name that session.",
    when: "document_apply or scene_apply arrived without a generation block (or without a sessionId) while the artifact and tab hold an active session.",
    fix: "Read the session with artifact_generation_get, then resend the same batch with generation: { sessionId, nextIntent?, close? } and deliver only pending reservation ids.",
  },
  {
    code: "generation_session_id_mismatch",
    meaning: "The generation sessionId does not belong to this artifact and tab.",
    when: "A document_apply, scene_apply or generation update named another session.",
    fix: "Use the sessionId the start or read answered for this artifactId and tab; never guess a session id.",
  },
  {
    code: "generation_kind_mismatch",
    meaning: "The delivery tool does not match the session kind.",
    when: "document_apply met a canvas session, or scene_apply met a markdown session.",
    fix: "Use document_apply with replace_block for a markdown session, or scene_apply with add_frame for a canvas session.",
  },
  {
    code: "generation_not_active",
    meaning: "The generation session is completed, cancelled or failed, so it accepts no delivery.",
    when: "A batch arrived after the session closed.",
    fix: "Read the session: a completed session keeps what was delivered and is never reopened; a failed one may be resumed once; edit an existing artifact with its normal tools instead of reopening a closed session.",
  },
  {
    code: "progress_seq_mismatch",
    meaning: "expectedProgressSeq is behind the session progressSeq.",
    when: "Two generation updates raced and this one sent an older progress pointer.",
    fix: "Read the session with artifact_generation_get, rebuild the mutation on currentProgressSeq and resend it with its own idempotencyKey.",
  },
  {
    code: "reservation_withdrawn",
    meaning: "That reservation was withdrawn before the batch landed, so the whole batch wrote nothing.",
    when: "A batch named a reservation id a person or an earlier update withdrew.",
    fix: "Omit the withdrawn id, keep the pending reservations and resend the batch; never recreate or rename it. unavailable and remaining name exactly what changed.",
  },
  {
    code: "reservation_already_delivered",
    meaning: "That reservation was already completed, and a delivered placeholder is single use.",
    when: "A second batch tried to fill the same reservation id.",
    fix: "Do not touch delivered content: deliver only the pending ids remaining lists, or stop when none are left. A replay with the same idempotencyKey returns replayed: true instead.",
  },
  {
    code: "reservation_unavailable",
    meaning: "A reservation id in the mutation or batch is not a live pending reservation.",
    when: "Withdraw, intent or delivery named an id that is withdrawn, already completed or not in the plan; unavailable names the reason.",
    fix: "Read the snapshot, drop the unavailable ids and resend only the live pending ones; never invent or rename reservation ids.",
  },
  {
    code: "reservation_placement_mismatch",
    meaning: "The frame did not use the placement its canvas reservation declared.",
    when: "scene_apply add_frame sent a frame whose page, x, y, w or h differ from the reservation placement.",
    fix: "Copy the placement the session reported into the frame and resend the batch; the whole batch wrote nothing.",
  },
  {
    code: "edit_not_announced",
    meaning:
      "A later phase will require announcing an edit before its batch lands, so the person sees the agent presence inside the artifact first.",
    when: "Reserved for the phase that turns edit announcements into a requirement; in v1 a write without an announcement still applies and only answers the notice edit_unannounced.",
    fix: "Call artifact_edit_announce with the target you are about to change, then resend the same batch while that announcement is active.",
  },
  {
    code: "version_mismatch",
    meaning: "This tool expects another document format version.",
    when: "A Docs v2 tool met a v1 draft or revision, or a v1 tool met a v2 draft; expectedFormatVersion and actualFormatVersion name both sides.",
    fix: "Use the tool family matching the version: v1 document tools for format 1 and document_v2_read/document_v2_apply for format 2. Nothing was changed.",
  },
  {
    code: "unsupported_document_version",
    meaning: "The stored document declares a format version this build does not know.",
    when: "A draft, revision or operation envelope carries formatVersion outside 1 and 2, or an unknown operation schema.",
    fix: "Do not rewrite or downgrade the content: report the artifactId, tabId and formatVersion from the refusal to the person.",
  },
  {
    code: "doc_invalid",
    meaning: "The Docs v2 tree failed validation, so the call wrote nothing.",
    when: "A node, attribute, mark or operation would leave an invalid Doc v2 state; pointer and nodeId name the spot.",
    fix: "Read the current nodes with document_v2_read, rebuild the operation with the shape it reports and resend the whole corrected call.",
  },
  {
    code: "block_protected",
    meaning: "The write touches a block a person protected from agent edits.",
    when: "An agent operation changes a protected node, its subtree, its container or a structural table change around it; nodeId, tabId and pointer name the target.",
    fix: "Do not retry or edit around the protection: ask the person to unprotect the block or choose another spot.",
  },
  {
    code: "node_not_found",
    meaning: "The Docs v2 nodeId or path does not exist in this tab.",
    when: "document_v2_read or document_v2_apply addresses a node the current draft no longer holds.",
    fix: "Read document_v2_read for the tab and use the nodeId and guard it answers; rebuild the batch from current content.",
  },
  {
    code: "guard_mismatch",
    meaning: "A Docs v2 subtree guard no longer matches the live node.",
    when: "document_v2_apply carried a guard from an older read and the node changed since then.",
    fix: "Read document_v2_read again, copy the fresh guard and rebuild only your change against the current node.",
  },
  {
    code: "duplicate_node_id",
    meaning: "A nodeId already exists elsewhere in the artifact.",
    when: "An insert, copy or markdown conversion reused an n_ id already held by another node or tab.",
    fix: "Generate fresh n_ ids with 32 lowercase hex characters for new nodes and resend the batch.",
  },
  {
    code: "unknown_section",
    meaning: "No heading matches the section selector.",
    when: "document_v2_read section names a heading title or nodeId the tab does not hold; headings lists what exists.",
    fix: "Pick a title or nodeId from headings, or read with outline mode first and resend the read.",
  },
  {
    code: "markdown_empty",
    meaning: "A Markdown edit converted to no blocks.",
    when: "insert_markdown or replace_markdown received whitespace or Markdown that produces no node.",
    fix: "Send non-empty Markdown that represents the blocks you want, or use delete_node to remove a node.",
  },
  {
    code: "doc_v2_write_transport_required",
    meaning: "Docs v2 writes need an authorized room transport, and this instance has none configured.",
    when: "document_v2_apply ran without the injected authorized transport that serializes writers per room.",
    fix: "Do not write through another path: report that Docs v2 writes are not enabled on this instance yet, and keep v1 tools for format 1 documents.",
  },
  {
    code: "doc_v2_backend_unavailable",
    meaning: "This instance did not wire the Docs v2 read backend.",
    when: "document_v2_read was called on an artifact tool server built without the Docs v2 read port.",
    fix: "Report that Docs v2 reads are unavailable on this deployment; no argument changes that.",
  },
  {
    code: "unknown_topic",
    meaning: "howto does not document that topic id.",
    when: "topic is not one of the ids howto lists, and not a refusal.<code> a refusal named.",
    fix: "Call howto with no topic to see the ids, then ask for the one you need.",
  },
];

const GUIDES_BY_CODE = new Map(REFUSAL_GUIDES.map((guide) => [guide.code, guide]));

export const REFUSAL_GUIDE_SUFFIX =
  "A refusal changes nothing else, so fix what this names and resend the whole corrected call, never unchanged and never blind.";

export const refusalGuide = (code: string): RefusalGuide | undefined => GUIDES_BY_CODE.get(code);

export const refusalTopicId = (code: string): string => REFUSAL_TOPIC_PREFIX + code;

export const refusalTopicBody = (guide: RefusalGuide): string =>
  [
    `${guide.code}: ${guide.meaning}`,
    `When it happens: ${guide.when}`,
    `What to do: ${guide.fix}`,
    REFUSAL_GUIDE_SUFFIX,
  ].join("\n\n");

export const refusalTopicOf = (topic: string): { id: string; body: string } | undefined => {
  if (!topic.startsWith(REFUSAL_TOPIC_PREFIX)) return undefined;
  const guide = refusalGuide(topic.slice(REFUSAL_TOPIC_PREFIX.length));
  return guide === undefined ? undefined : { id: refusalTopicId(guide.code), body: refusalTopicBody(guide) };
};

export const REFUSAL_TOPIC_ENTRY = {
  id: REFUSAL_TOPIC_PREFIX + "<code>",
  summary: "What to do after one refusal: pass topic refusal.<code> with a code a refusal named",
};
