import { z } from "zod";

import {
  artifactDetailSchema,
  artifactListResponseSchema,
  createArtifactRequestSchema,
  createArtifactResponseSchema,
  okResponseSchema,
  sharedArtifactListResponseSchema,
  v1ArtifactBytesResponseSchema,
  v1ArtifactUpdateRequestSchema,
} from "@artiflow/contracts/artifacts";
import {
  assignCommentRequestSchema,
  commentListResponseSchema,
  commentMutationResponseSchema,
  commentParticipantsResponseSchema,
  commentReactionRequestSchema,
  commentReactionsResponseSchema,
  createCommentRequestSchema,
  relinkCommentRequestSchema,
  updateCommentRequestSchema,
} from "@artiflow/contracts/comments";
import {
  documentResponseSchema,
  documentV2ResponseSchema,
  htmlDocumentResponseSchema,
  revisionListResponseSchema,
  savedRevisionSchema,
} from "@artiflow/contracts/document";
import {
  createLinkRequestSchema,
  createShareRequestSchema,
  linkListResponseSchema,
  linkRevealSchema,
  shareListResponseSchema,
  shareRoleSchema,
  updateShareRoleRequestSchema,
  updateShareRoleResponseSchema,
} from "@artiflow/contracts/shares";
import { sceneApplyInput } from "@artiflow/mcp-server/scene-tools";
import {
  docV2ApplyInput,
  docV2DecideInput,
  docV2HistoryInput,
  docV2RestoreInput,
  docV2SuggestInput,
  docV2SuggestionsInput,
  docV2VersionCreateInput,
} from "@artiflow/mcp-server/doc-v2-tools";
import {
  documentApplyRequestSchema,
  generationStartInputSchema,
  generationUpdateInputSchema,
} from "@artiflow/mcp-server/generation-tools";

import { API_V1_RULES } from "./scopes.ts";

type JsonObject = Record<string, unknown>;

const jsonSchema = (schema: z.ZodType): JsonObject => {
  const { $schema: _schema, ...rest } = z.toJSONSchema(schema, { target: "draft-2020-12" });
  return rest as JsonObject;
};

const errorSchema = z
  .object({ error: z.string() })
  .describe(
    "A route refusal. Codes include invalid_request, text_required, not_found, gone, forbidden, insufficient_scope, invalid_token, method_not_allowed, conflict, concurrent_commit, concurrent_edit, wrong_kind, no_current_revision, already_shared, already_revoked, invalid_role, revision_not_found, comment_not_found, recipient_not_found, artifact_unavailable and internal_error.",
  );
const tooLargeSchema = z
  .object({ error: z.literal("too_large"), maxBytes: z.number().int().optional() })
  .describe("A size cap refused the request. maxBytes is the cap that applied.");
const currentRevisionSchema = z.object({
  error: z.string(),
  currentRevisionId: z.string().optional(),
});
const savedDocumentSchema = savedRevisionSchema;
const restoreRequestSchema = z.object({
  expectedRevisionId: z.string().min(1),
  tabId: z.string().optional(),
});
const saveDocumentRequestSchema = z.looseObject({
  text: z.string(),
  expectedRevisionId: z.string().optional(),
  expectedSeq: z.number().int().nonnegative().optional(),
  requestId: z.string().optional(),
  tabId: z.string().optional(),
});
const artifactDocumentSchema = z.union([documentResponseSchema, documentV2ResponseSchema, htmlDocumentResponseSchema]);
const shareGrantResponseSchema = z.looseObject({
  id: z.string().min(1),
  sharedWith: z.object({ email: z.string() }),
  createdAt: z.string(),
  role: shareRoleSchema,
});
const linkResolutionSchema = z.looseObject({
  artifactId: z.string(),
  title: z.string().nullable(),
  kind: z.string(),
  revisionId: z.string(),
  revisionNumber: z.number().int(),
  pinnedRevision: z.boolean(),
  url: z.string().optional(),
  link: z.string(),
  target: z
    .looseObject({
      view: z.string().nullable(),
      width: z.number().nullable(),
      frame: z.object({ id: z.string(), name: z.string() }).nullable(),
      page: z.object({ id: z.string(), name: z.string() }).nullable(),
    })
    .nullable(),
  missing: z.enum(["artboard", "page"]).nullable(),
});
const sceneOutlineSchema = z.looseObject({
  artifactId: z.string(),
  revisionId: z.string(),
  seq: z.number().int(),
  formatVersion: z.number().int(),
  frameCount: z.number().int(),
  looseNodeCount: z.number().int(),
  frames: z.array(z.record(z.string(), z.unknown())),
  pageCount: z.number().int(),
  pages: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      frameCount: z.number().int(),
      noteCount: z.number().int(),
    }),
  ),
  guides: z.record(z.string(), z.unknown()).nullable(),
  delivery: z.record(z.string(), z.unknown()).optional(),
});
const sceneReadSchema = z.looseObject({
  artifactId: z.string(),
  revisionId: z.string(),
  seq: z.number().int(),
  canvas: z.record(z.string(), z.unknown()).optional(),
  frame: z.record(z.string(), z.unknown()).optional(),
});
const sceneSystemSchema = z.looseObject({
  artifactId: z.string(),
  revisionId: z.string(),
  seq: z.number().int(),
  formatVersion: z.number().int(),
  tokens: z.array(z.record(z.string(), z.unknown())),
  css: z.string(),
  components: z.array(z.record(z.string(), z.unknown())),
  dangling: z.array(z.record(z.string(), z.unknown())),
});
const sceneApplySchema = z.looseObject({
  artifactId: z.string(),
  baseSeq: z.number().int(),
  seq: z.number().int(),
  applied: z.number().int(),
  replayed: z.boolean(),
  published: z.boolean(),
  revisionId: z.string().nullable(),
  publishedSeq: z.number().int(),
  publish: z.enum(["published", "pending", "failed"]),
  publishFailure: z.string().nullable(),
  boxes: z.array(z.record(z.string(), z.unknown())),
  violations: z.array(z.record(z.string(), z.unknown())),
  frames: z.array(z.record(z.string(), z.unknown())).optional(),
});
const sceneApplyRequestSchema = sceneApplyInput.omit({ artifactId: true });
const generationSessionResponseSchema = z.looseObject({
  sessionId: z.string(),
  artifactId: z.string(),
  tabId: z.string(),
  kind: z.enum(["markdown", "canvas"]),
  title: z.string().nullable(),
  status: z.enum(["active", "completed", "cancelled", "failed"]),
  activity: z.enum(["working", "idle"]),
  currentIntent: z.object({ label: z.string(), reservationId: z.string().optional() }).nullable(),
  progressSeq: z.number().int(),
  shareableSeq: z.number().int(),
  reservations: z.array(z.record(z.string(), z.unknown())),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastActivityAt: z.string(),
  closedAt: z.string().nullable(),
  draftSeq: z.number().int(),
  publishedSeq: z.number().int(),
  url: z.string().optional(),
});
const generationUpdateResponseSchema = generationSessionResponseSchema.extend({
  replayed: z.boolean(),
  reservationsAdded: z.array(z.record(z.string(), z.unknown())),
  reservationsWithdrawn: z.array(z.string()),
});
const generationLiveResponseSchema = z.looseObject({
  progressSeq: z.number().int(),
  shareableSeq: z.number().int(),
  generation: z.looseObject({
    sessionId: z.string(),
    artifactId: z.string(),
    tabId: z.string(),
    kind: z.enum(["markdown", "canvas"]),
    title: z.string().nullable(),
    status: z.enum(["active", "completed", "cancelled", "failed"]),
    activity: z.enum(["working", "idle"]),
    currentIntent: z.object({ label: z.string(), reservationId: z.string().optional() }).nullable(),
    progressSeq: z.number().int(),
    shareableSeq: z.number().int(),
    reservations: z.array(z.record(z.string(), z.unknown())),
    createdAt: z.string(),
    updatedAt: z.string(),
    lastActivityAt: z.string(),
    closedAt: z.string().nullable(),
  }),
  shareable: z.looseObject({
    kind: z.enum(["markdown", "canvas"]),
  }),
});
const docV2ReadSchema = z.looseObject({
  artifactId: z.string(),
  tabId: z.string(),
  formatVersion: z.number().int(),
  schemaVersion: z.number().int(),
  seq: z.number().int(),
  digest: z.string(),
  mode: z.string(),
});
const docV2ApplySchema = z.looseObject({
  artifactId: z.string(),
  tabId: z.string(),
  formatVersion: z.number().int(),
  schemaVersion: z.number().int(),
  baseSeq: z.number().int(),
  requestKey: z.string(),
  replayed: z.boolean(),
  appliedOps: z.number().int(),
  tabs: z.array(z.record(z.string(), z.unknown())),
  affectedTabIds: z.array(z.string()),
  documentDigest: z.string(),
  losses: z.array(z.record(z.string(), z.unknown())),
});
const docV2ApplyRequestSchema = docV2ApplyInput.omit({ artifactId: true });
const docV2HistorySchema = z.looseObject({
  artifactId: z.string(),
  entries: z.array(z.record(z.string(), z.unknown())).optional(),
  total: z.number().int().optional(),
  version: z.record(z.string(), z.unknown()).optional(),
});
const docV2HistoryRequestSchema = docV2HistoryInput.omit({ artifactId: true });
const docV2VersionCreateRequestSchema = docV2VersionCreateInput.omit({ artifactId: true });
const docV2VersionCreateSchema = z.looseObject({
  artifactId: z.string(),
  versionId: z.string(),
  name: z.string(),
  createdAt: z.string(),
  tabs: z.array(z.record(z.string(), z.unknown())),
});
const docV2RestoreRequestSchema = docV2RestoreInput.omit({ artifactId: true });
const docV2RestoreSchema = z.looseObject({
  artifactId: z.string(),
  versionId: z.string(),
  restoredFromVersionId: z.string(),
  scope: z.string(),
  tabId: z.string(),
  requestKey: z.string(),
  replayed: z.boolean(),
  tabs: z.array(z.record(z.string(), z.unknown())),
  affectedTabIds: z.array(z.string()),
  documentDigest: z.string(),
});
const docV2SuggestionSchema = z.looseObject({
  id: z.string(),
  artifactId: z.string(),
  tabId: z.string(),
  status: z.enum(["open", "accepted", "rejected", "withdrawn"]),
  category: z.string(),
  author: z.record(z.string(), z.unknown()),
  members: z.array(z.string()),
  original: z.array(z.record(z.string(), z.unknown())),
  proposed: z.array(z.record(z.string(), z.unknown())),
  current: z.array(z.record(z.string(), z.unknown())),
  diverged: z.boolean(),
});
const docV2SuggestionListSchema = z.looseObject({
  artifactId: z.string(),
  tabId: z.string(),
  suggestions: z.array(docV2SuggestionSchema),
  groups: z.array(z.record(z.string(), z.unknown())).optional(),
});
const docV2SuggestRequestSchema = docV2SuggestInput.omit({ artifactId: true });
const docV2SuggestionsRequestSchema = docV2SuggestionsInput.omit({ artifactId: true });
const docV2DecideRequestSchema = docV2DecideInput.omit({ artifactId: true });
const docV2SuggestionDecisionSchema = z.looseObject({
  artifactId: z.string(),
  tabId: z.string(),
  verdict: z.enum(["accept", "reject", "withdraw"]),
  replayed: z.boolean(),
  suggestions: z.array(z.record(z.string(), z.unknown())),
  applied: z.record(z.string(), z.unknown()).nullable(),
});
const documentApplyResponseSchema = z.looseObject({
  artifactId: z.string(),
  tabId: z.string(),
  baseSeq: z.number().int(),
  seq: z.number().int(),
  applied: z.number().int(),
  replayed: z.boolean(),
  published: z.boolean(),
  revisionId: z.string().nullable(),
  publishedSeq: z.number().int(),
  publish: z.enum(["published", "pending", "failed"]),
  publishFailure: z.string().nullable(),
  blocks: z.array(z.record(z.string(), z.unknown())),
  deletedBlocks: z.array(z.string()),
  notices: z.array(z.record(z.string(), z.unknown())),
  stored: z.boolean().optional(),
  generation: z.record(z.string(), z.unknown()).optional(),
});

const schemas: Record<string, JsonObject> = {
  Error: jsonSchema(errorSchema),
  TooLargeError: jsonSchema(tooLargeSchema),
  CurrentRevisionError: jsonSchema(currentRevisionSchema),
  ArtifactList: jsonSchema(artifactListResponseSchema),
  SharedArtifactList: jsonSchema(sharedArtifactListResponseSchema),
  ArtifactDetail: jsonSchema(artifactDetailSchema),
  ArtifactDocument: jsonSchema(artifactDocumentSchema),
  ArtifactBytes: jsonSchema(v1ArtifactBytesResponseSchema),
  RevisionList: jsonSchema(revisionListResponseSchema),
  SavedRevision: jsonSchema(savedRevisionSchema),
  SavedDocument: jsonSchema(savedDocumentSchema),
  CreateArtifactRequest: jsonSchema(createArtifactRequestSchema),
  CreateArtifactResponse: jsonSchema(createArtifactResponseSchema),
  UpdateArtifactRequest: jsonSchema(v1ArtifactUpdateRequestSchema),
  SaveDocumentRequest: jsonSchema(saveDocumentRequestSchema),
  RestoreRequest: jsonSchema(restoreRequestSchema),
  CommentList: jsonSchema(commentListResponseSchema),
  CreateCommentRequest: jsonSchema(createCommentRequestSchema),
  CommentMutation: jsonSchema(commentMutationResponseSchema),
  UpdateCommentRequest: jsonSchema(updateCommentRequestSchema),
  AssignCommentRequest: jsonSchema(assignCommentRequestSchema),
  CommentReactionRequest: jsonSchema(commentReactionRequestSchema),
  CommentReactions: jsonSchema(commentReactionsResponseSchema),
  RelinkCommentRequest: jsonSchema(relinkCommentRequestSchema),
  CommentParticipants: jsonSchema(commentParticipantsResponseSchema),
  ShareList: jsonSchema(shareListResponseSchema),
  CreateShareRequest: jsonSchema(createShareRequestSchema),
  UpdateShareRoleRequest: jsonSchema(updateShareRoleRequestSchema),
  ShareRoleResponse: jsonSchema(updateShareRoleResponseSchema),
  ShareGrant: jsonSchema(shareGrantResponseSchema),
  LinkList: jsonSchema(linkListResponseSchema),
  CreateLinkRequest: jsonSchema(createLinkRequestSchema),
  LinkReveal: jsonSchema(linkRevealSchema),
  LinkResolution: jsonSchema(linkResolutionSchema),
  SceneOutline: jsonSchema(sceneOutlineSchema),
  SceneRead: jsonSchema(sceneReadSchema),
  SceneSystem: jsonSchema(sceneSystemSchema),
  SceneApply: jsonSchema(sceneApplySchema),
  SceneApplyRequest: jsonSchema(sceneApplyRequestSchema),
  GenerationSessionResponse: jsonSchema(generationSessionResponseSchema),
  GenerationLiveSnapshot: jsonSchema(generationLiveResponseSchema),
  GenerationStartRequest: jsonSchema(generationStartInputSchema),
  GenerationUpdateRequest: jsonSchema(generationUpdateInputSchema),
  GenerationUpdateResponse: jsonSchema(generationUpdateResponseSchema),
  DocumentApplyRequest: jsonSchema(documentApplyRequestSchema),
  DocumentApply: jsonSchema(documentApplyResponseSchema),
  DocV2Read: jsonSchema(docV2ReadSchema),
  DocV2ApplyRequest: jsonSchema(docV2ApplyRequestSchema),
  DocV2Apply: jsonSchema(docV2ApplySchema),
  DocV2History: jsonSchema(docV2HistorySchema),
  DocV2HistoryRequest: jsonSchema(docV2HistoryRequestSchema),
  DocV2VersionCreateRequest: jsonSchema(docV2VersionCreateRequestSchema),
  DocV2VersionCreate: jsonSchema(docV2VersionCreateSchema),
  DocV2RestoreRequest: jsonSchema(docV2RestoreRequestSchema),
  DocV2Restore: jsonSchema(docV2RestoreSchema),
  DocV2Suggestion: jsonSchema(docV2SuggestionSchema),
  DocV2SuggestionList: jsonSchema(docV2SuggestionListSchema),
  DocV2SuggestRequest: jsonSchema(docV2SuggestRequestSchema),
  DocV2SuggestionsRequest: jsonSchema(docV2SuggestionsRequestSchema),
  DocV2DecideRequest: jsonSchema(docV2DecideRequestSchema),
  DocV2SuggestionDecision: jsonSchema(docV2SuggestionDecisionSchema),
  Ok: jsonSchema(okResponseSchema),
};

const jsonResponse = (description: string, component: string): JsonObject => ({
  description,
  content: { "application/json": { schema: { $ref: `#/components/schemas/${component}` } } },
});

const challengeHeader = {
  description: "Bearer challenge. A 401 carries the resource metadata; a 403 names the missing scope.",
  schema: { type: "string" },
};

const unauthorized = (): JsonObject => ({
  ...jsonResponse(
    "The bearer token is missing, malformed, expired or issued for another resource (invalid_token).",
    "Error",
  ),
  headers: { "WWW-Authenticate": challengeHeader },
});

const insufficientScope = (): JsonObject => ({
  ...jsonResponse("The token does not carry the scope this operation requires.", "Error"),
  headers: { "WWW-Authenticate": challengeHeader },
});

const internalError = (): JsonObject =>
  jsonResponse("The instance could not complete the request; the body carries a stable error code.", "Error");

const serviceUnavailable = (description: string): JsonObject => jsonResponse(description, "Error");

const notFound = (description = "The artifact is unknown, deleted or not visible to this account."): JsonObject =>
  jsonResponse(description, "Error");

const invalidRequest = (description = "The body or a parameter does not match the schema."): JsonObject =>
  jsonResponse(description, "Error");

const tooLarge = (): JsonObject => jsonResponse("A size cap refused the request.", "TooLargeError");

const conflict = (description: string): JsonObject => jsonResponse(description, "Error");

const ok = (): JsonObject => jsonResponse("The operation completed.", "Ok");

const queryParameter = (name: string, description: string, schema: JsonObject = { type: "string" }): JsonObject => ({
  name,
  in: "query",
  required: false,
  description,
  schema,
});

const pathParameter = (name: string, description: string): JsonObject => ({
  name,
  in: "path",
  required: true,
  description,
  schema: { type: "string" },
});

const parameterDescription: Record<string, string> = {
  artifactId: "Artifact id returned by a create or list call.",
  revisionId: "Revision id copied from a revision, detail or document response.",
  commentId: "Comment id returned by the create call.",
  shareId: "Invitation id returned by the share list or create call.",
  linkId: "Public link id returned by the link list or create call.",
};

const pathParameters = (path: string): JsonObject[] =>
  [...path.matchAll(/\{([^}]+)\}/g)].map((match) => {
    const name = match[1] ?? "";
    return pathParameter(name, parameterDescription[name] ?? "Path parameter.");
  });

const publicPath = (rulePath: string): string => {
  const segments = rulePath.replace(/^\/api/, "").split("/");
  return segments
    .map((segment, index) => {
      if (!segment.startsWith(":")) return segment;
      if (segment === ":id") return "{artifactId}";
      if (segment === ":rid") return "{revisionId}";
      if (segment === ":cid") {
        const owner = segments[index - 1] ?? "";
        if (owner === "comments") return "{commentId}";
        if (owner === "shares") return "{shareId}";
        if (owner === "links") return "{linkId}";
        return "{id}";
      }
      return `{${segment.slice(1)}}`;
    })
    .join("/");
};

type OperationSpec = {
  operationId: string;
  summary: string;
  description: string;
  tags: [string];
  parameters?: JsonObject[];
  body?: { schema: string; required: boolean; description: string };
  responses: Record<string, JsonObject>;
};

const operationOf = (method: string, path: string): OperationSpec | null => {
  const key = `${method} ${path}`;
  switch (key) {
    case "GET /api/artifacts":
      return {
        operationId: "listArtifacts",
        summary: "List the artifacts you own",
        description: "Returns the artifacts owned by the token subject, newest first, at most 100 rows.",
        tags: ["Artifacts"],
        responses: {
          "200": jsonResponse("The artifacts you own.", "ArtifactList"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/shared":
      return {
        operationId: "listSharedArtifacts",
        summary: "List the artifacts shared with you",
        description: "Returns the artifacts granted to the token subject by another account, at most 200 rows.",
        tags: ["Artifacts"],
        responses: {
          "200": jsonResponse("The artifacts another account shared with you.", "SharedArtifactList"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id":
      return {
        operationId: "getArtifact",
        summary: "Get one artifact",
        description:
          "Returns the artifact detail, the current revision reference and the capabilities this account holds.",
        tags: ["Artifacts"],
        responses: {
          "200": jsonResponse("The artifact detail.", "ArtifactDetail"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/document":
      return {
        operationId: "getArtifactDocument",
        summary: "Read a document",
        description:
          "Returns the draft of a markdown artifact (format 1 text or the format 2 structured tree), or the sandboxed HTML document of an html artifact. Query an earlier revision with revision.",
        tags: ["Revisions and bytes"],
        parameters: [
          queryParameter("tabId", "Tab to read. Defaults to main; markdown artifacts only."),
          queryParameter("revision", "Published revision id to read instead of the live draft."),
        ],
        responses: {
          "200": jsonResponse("The document source or the HTML document.", "ArtifactDocument"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the requested revision is unknown."),
          "409": conflict("The artifact is not a document (not_html), has no current revision, or the tab is unknown."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/bytes":
      return {
        operationId: "getArtifactBytes",
        summary: "Read artifact bytes",
        description:
          "Returns the current revision bytes, base64-encoded and verified against the stored SHA-256. Query revisionId to read one pinned revision.",
        tags: ["Revisions and bytes"],
        parameters: [queryParameter("revisionId", "Revision id to read instead of the current revision.")],
        responses: {
          "200": jsonResponse("The revision bytes.", "ArtifactBytes"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the requested revision is unknown."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/revisions":
      return {
        operationId: "listArtifactRevisions",
        summary: "List revisions",
        description: "Returns the revision history, newest first, at most 200 rows.",
        tags: ["Revisions and bytes"],
        responses: {
          "200": jsonResponse("The revision history.", "RevisionList"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/comments":
      return {
        operationId: "listArtifactComments",
        summary: "List comment threads",
        description:
          "Returns comment threads with their anchors, replies and the canComment flag. Query tab to filter markdown comments to one tab.",
        tags: ["Comments"],
        parameters: [queryParameter("tab", "Tab id whose markdown comments are returned.")],
        responses: {
          "200": jsonResponse("The comment threads.", "CommentList"),
          "400": invalidRequest("The tab parameter is not a tab of this document."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/scene/system":
      return {
        operationId: "getSceneSystem",
        summary: "Read the scene design system",
        description:
          "Returns the design tokens, CSS, components and dangling component references of a canvas or deck.",
        tags: ["Scenes"],
        responses: {
          "200": jsonResponse("The scene design system.", "SceneSystem"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "409": conflict("The artifact is not a canvas or deck."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/scene/outline":
      return {
        operationId: "getSceneOutline",
        summary: "Read a scene outline",
        description: "Returns the frames, pages and delivery summary of a canvas or deck without the full node tree.",
        tags: ["Scenes"],
        responses: {
          "200": jsonResponse("The scene outline.", "SceneOutline"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "409": conflict("The artifact is not a canvas or deck."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/scene/read":
      return {
        operationId: "readScene",
        summary: "Read scene nodes",
        description:
          "Returns loose canvas nodes, or one frame with its nodes. frameId selects the frame, nodeIds narrows the nodes and includeElements adds the artboard tree.",
        tags: ["Scenes"],
        parameters: [
          queryParameter("frameId", "Frame id to read. Omit it to read the loose canvas nodes."),
          queryParameter("nodeIds", "Comma-separated node ids to read. At most 200 ids."),
          queryParameter("elementId", "Element id to read from an artboard tree. Requires frameId."),
          queryParameter("includeElements", "Set to true to include the artboard element tree. Requires frameId.", {
            type: "string",
            enum: ["true"],
          }),
        ],
        responses: {
          "200": jsonResponse("The requested canvas or frame nodes.", "SceneRead"),
          "400": invalidRequest("The query parameters do not form a valid read."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact, frame or node is unknown."),
          "409": conflict("The artifact is not a canvas or deck."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/generation":
      return {
        operationId: "startGeneration",
        summary: "Start a progressive generation session",
        description:
          "Creates a markdown document or canvas with its first valid revision, a draft at sequence 0 and a generation session plan of pending reservations. kind defaults to markdown and outline creates placeholder blocks or canvas frame ids. idempotencyKey replays the same artifact and session for the same payload and refuses a different payload with request_payload_mismatch. Returns the session snapshot with draftSeq as the baseSeq document_apply or scene_apply takes, plus url when the viewer origin is configured.",
        tags: ["Generation"],
        body: {
          schema: "GenerationStartRequest",
          required: true,
          description:
            "The title, kind, optional outline of reservation labels and placements, and the idempotency key.",
        },
        responses: {
          "201": jsonResponse("The new session snapshot and its viewer link.", "GenerationSessionResponse"),
          "400": invalidRequest("The body or an outline entry is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "409": conflict("The idempotency key conflicts with another creation payload or is still in progress."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/generation/live":
      return {
        operationId: "getGenerationLive",
        summary: "Read the confirmed live generation view",
        description:
          "Returns the authorized confirmed generation state for an artifact and tab: progressSeq, shareableSeq, the public session snapshot (plan reservations, status, activity, intent, timestamps) and the confirmed shareable view. It never returns private draft text or draft block ids, never moves publishedSeq or currentRevisionId, and reconciles pending markdown reservations through the A2/A3 rules. Accepts a dashboard session cookie or an Authorization bearer token with artifacts:read. Query tokens are not accepted.",
        tags: ["Generation"],
        parameters: [queryParameter("tab", "Tab id of the session. Defaults to main.")],
        responses: {
          "200": jsonResponse("The authorized confirmed generation snapshot.", "GenerationLiveSnapshot"),
          "400": invalidRequest("The tab id is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("No generation session exists, the artifact is not readable, or the account is inactive."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/generation/events":
      return {
        operationId: "streamGenerationEvents",
        summary: "Stream confirmed live generation events",
        description:
          "Opens a Server-Sent Events stream (text/event-stream, no-store, x-accel-buffering:no) with the authorized confirmed generation snapshot. Immediately sends the current snapshot as an event whose id is progressSeq and whose data is the GenerationLiveSnapshot JSON, then sends an event whenever progressSeq or shareableSeq advances, ordered and without duplicates or regressions, plus periodic keepalive comments. Supports reconnection with Last-Event-ID or after: the current authoritative snapshot is always sent first and the client deduplicates by progressSeq/shareableSeq. Authorization is rechecked every tick and the stream closes when access is revoked, a public link is rotated or revoked or becomes pinned, the artifact is deleted, the account is deactivated or the session disappears. Dashboard EventSource clients authenticate with the session cookie; API v1 clients must use an Authorization bearer header (for example fetch streaming), because query tokens are not accepted.",
        tags: ["Generation"],
        parameters: [
          queryParameter("tab", "Tab id of the session. Defaults to main."),
          queryParameter(
            "after",
            "Last progressSeq already received by the client. The current snapshot is still sent first.",
          ),
        ],
        responses: {
          "200": {
            description:
              "A Server-Sent Events stream of GenerationLiveSnapshot payloads. Each event carries id: <progressSeq> and data: <GenerationLiveSnapshot JSON>.",
            content: { "text/event-stream": { schema: { type: "string" } } },
          },
          "400": invalidRequest("The tab id is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("No generation session exists, the artifact is not readable, or the account is inactive."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/generation":
      return {
        operationId: "getGeneration",
        summary: "Read a generation session",
        description:
          "Returns the session snapshot for an artifact and tab (query tab, default main), reconciling pending markdown reservations against the live document: a placeholder deleted or consumed by a person becomes withdrawn persistently and the confirmed shareable view drops only that placeholder. Includes draftSeq and url when the viewer origin is configured.",
        tags: ["Generation"],
        parameters: [queryParameter("tab", "Tab id of the document session. Defaults to main.")],
        responses: {
          "200": jsonResponse("The reconciled session snapshot and viewer link.", "GenerationSessionResponse"),
          "400": invalidRequest("The tab id is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("No generation session exists for this artifact and tab."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/generation/update":
      return {
        operationId: "updateGeneration",
        summary: "Update a generation session",
        description:
          "Applies one atomic mutation to the artifact's generation session: activity, intent, append reservations, withdraw pending reservations, or the lifecycle actions cancel, fail, complete and resume. sessionId, when sent, must match the session of the artifact and tab. idempotencyKey replays the same payload without advancing progressSeq or shareableSeq; a different payload refuses with request_payload_mismatch. expectedProgressSeq guards against concurrent updates with a retryable progress_seq_mismatch carrying currentProgressSeq.",
        tags: ["Generation"],
        body: {
          schema: "GenerationUpdateRequest",
          required: true,
          description:
            "The mutation, its idempotency key, optional expectedProgressSeq and optional matching sessionId or tabId.",
        },
        responses: {
          "200": jsonResponse(
            "The updated session snapshot, mutation accounting and viewer link.",
            "GenerationUpdateResponse",
          ),
          "400": invalidRequest("The body, target or mutation is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("No generation session exists for this artifact and tab."),
          "409": conflict("The session state or expected progress sequence conflicts with this update."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/document/apply":
      return {
        operationId: "applyDocumentOperations",
        summary: "Apply document operations",
        description:
          "Applies an atomic batch of markdown operations under baseSeq and idempotencyKey, the same contract as the document_apply MCP tool. Without a generation session the historical behavior is unchanged. With a generation session, generation.sessionId is required and the active session accepts only replace_block operations on distinct live pending reservations; a successful batch marks them completed, updates the session plan and confirmed shareable view, and never publishes the historical revision.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocumentApplyRequest",
          required: true,
          description: "The base sequence, idempotency key, operations and optional generation block.",
        },
        responses: {
          "200": jsonResponse(
            "The applied sequence, changed blocks and optional generation batch state.",
            "DocumentApply",
          ),
          "400": invalidRequest("The body, an operation or the generation block is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is unknown or not owned by this account."),
          "409": conflict(
            "The artifact is not a markdown document, the base sequence is stale, the idempotency key conflicts, or the generation session is not active.",
          ),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/doc-v2/read":
      return {
        operationId: "readDocV2Draft",
        summary: "Read a Docs v2 draft selectively",
        description:
          "Reads a format 2 document draft by tab and mode: outline (top-level blocks), nodes selected by nodeIds, heading section, ordinal range and pagination, or an explicit Markdown projection with its declared losses. Returns compact structured entries with version, sequence, digest and subtree guards. A v1 draft refuses with version_mismatch and an unknown version with unsupported_document_version.",
        tags: ["Revisions and bytes"],
        parameters: [
          queryParameter("tabId", "Tab id to read. Defaults to main."),
          queryParameter("mode", "outline, nodes or markdown. Defaults to outline.", {
            type: "string",
            enum: ["outline", "nodes", "markdown"],
          }),
          queryParameter("section", "Heading title or nodeId selecting a section."),
          queryParameter("nodeIds", "Comma-separated node ids selecting their subtrees."),
          queryParameter(
            "rangeStart",
            "Inclusive range start: node ordinal in nodes mode or top-level block index in outline and markdown modes.",
          ),
          queryParameter("rangeEnd", "Exclusive range end paired with rangeStart."),
          queryParameter("offset", "Pagination offset over the selected entries or blocks."),
          queryParameter("limit", "Pagination limit, 1 to 50 entries or blocks."),
          queryParameter("includeGuards", "Set to false to omit subtree guards."),
          queryParameter("includeAttrs", "Set to false to omit node attributes."),
        ],
        responses: {
          "200": jsonResponse("The selected structured entries or Markdown projection.", "DocV2Read"),
          "400": invalidRequest("A selector, version or range is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact, tab, node or section is unknown."),
          "409": conflict("The draft is not format 2 or its stored tree is invalid."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/doc-v2/history":
      return {
        operationId: "listDocV2History",
        summary: "Read Docs v2 version and protection history",
        description:
          "Lists automatic and named versions, published revisions and block protection changes with actor and channel. Filters narrow by kind, tab, surface, author, date range and search; versionId returns one version's tabs and states. No visual comparison is provided.",
        tags: ["Revisions and bytes"],
        parameters: [
          queryParameter("kind", "Version kind or protection filter.", {
            type: "string",
            enum: ["named", "automatic", "protection"],
          }),
          queryParameter("tabId", "Tab id filter."),
          queryParameter("surface", "Channel filter.", { type: "string", enum: ["web", "mcp", "plugin", "api"] }),
          queryParameter("authorKind", "Actor kind filter.", { type: "string", enum: ["person", "agent"] }),
          queryParameter("authorId", "Actor id filter."),
          queryParameter("from", "Inclusive lower bound of the entry timestamp."),
          queryParameter("to", "Inclusive upper bound of the entry timestamp."),
          queryParameter("search", "Text filter over names, actions and actors."),
          queryParameter("limit", "Result limit, 1 to 200."),
          queryParameter("versionId", "Version or revision:<id> to read in detail."),
        ],
        responses: {
          "200": jsonResponse("The history entries or one version detail.", "DocV2History"),
          "400": invalidRequest("A history filter is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or version is unknown."),
          "409": conflict("The draft is not a readable Docs v2 draft."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/doc-v2/suggestions":
      return {
        operationId: "listDocV2Suggestions",
        summary: "List Docs v2 suggestions and grouped review views",
        description:
          "Lists suggestions for one tab with original, proposed and current previews, divergence flags, authorship with channel, status filters and optional groups by block, section, category, author or intervention.",
        tags: ["Revisions and bytes"],
        parameters: [
          queryParameter("tabId", "Tab id; defaults to main."),
          queryParameter("status", "Suggestion status filter.", {
            type: "string",
            enum: ["open", "accepted", "rejected", "withdrawn"],
          }),
          queryParameter("groupBy", "Grouping for review views.", {
            type: "string",
            enum: ["block", "section", "category", "author", "intervention"],
          }),
        ],
        responses: {
          "200": jsonResponse("The suggestions and optional groups.", "DocV2SuggestionList"),
          "400": invalidRequest("A suggestion filter is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or tab is unknown."),
          "409": conflict("The draft is not format 2."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/doc-v2/suggestions":
      return {
        operationId: "createDocV2Suggestion",
        summary: "Propose guarded operations against a Docs v2 draft",
        description:
          "Stores a Docs v2 suggestion without changing the draft or its sequence. Accepts text, attribute, structure and table operations; attribution comes from the authenticated principal and channel, never from the body.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocV2SuggestRequest",
          required: true,
          description: "The proposed operations and optional base sequence and intervention.",
        },
        responses: {
          "201": jsonResponse("The stored suggestion with previews and guards.", "DocV2Suggestion"),
          "400": invalidRequest("The operations, target or intervention are invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or tab is unknown."),
          "409": conflict("The draft changed or is not format 2."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/doc-v2/suggestions/decide":
    case "POST /api/artifacts/:id/doc-v2/suggestions/:suggestionId/decide":
      return {
        operationId: path.includes(":suggestionId") ? "decideDocV2Suggestion" : "decideDocV2SuggestionGroup",
        summary: path.includes(":suggestionId")
          ? "Accept, reject or withdraw one Docs v2 suggestion"
          : "Accept, reject or withdraw a Docs v2 suggestion group",
        description:
          "Decides one suggestion or every open suggestion in a group atomically. Accept applies the stored operations and the decision state in one transaction, refuses divergent content with original, proposed and current previews, and replays an idempotencyKey without applying twice.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocV2DecideRequest",
          required: true,
          description: "The verdict, target and optional idempotency key and expected sequence.",
        },
        responses: {
          "200": jsonResponse("The decided suggestions and optional applied result.", "DocV2SuggestionDecision"),
          "400": invalidRequest("The body, target or verdict is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact, suggestion or group is unknown."),
          "409": conflict("The suggestion is closed, divergent or the draft changed."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/doc-v2/versions":
      return {
        operationId: "createDocV2NamedVersion",
        summary: "Save a named Docs v2 version",
        description:
          "Captures every format 2 tab of a Docs v2 draft as one named version without changing content, sequence or permissions.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocV2VersionCreateRequest",
          required: true,
          description: "The version name.",
        },
        responses: {
          "200": jsonResponse("The created named version.", "DocV2VersionCreate"),
          "400": invalidRequest("The version name is missing or invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or a format 2 draft is unknown."),
          "409": conflict("The draft is not a Docs v2 draft."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/doc-v2/restore":
      return {
        operationId: "restoreDocV2Version",
        summary: "Restore a Docs v2 version scope",
        description:
          "Restores a named, automatic or published version at document, tab, section, block or cell scope as a new automatic version. Preserves anchors on surviving content, current permissions and current block protections (never restoring expired ones), keeps compatible later edits outside the scope and replays the same idempotencyKey. Refuses protected agent edits and writes only through the authorized room transport.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocV2RestoreRequest",
          required: true,
          description: "The version, scope, optional tab/node selector and idempotency key.",
        },
        responses: {
          "200": jsonResponse("The restore summary with replay flag.", "DocV2Restore"),
          "400": invalidRequest("The restore selection or key is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot edit the artifact.", "Error"),
          "404": notFound("The artifact, version, tab or node is unknown."),
          "409": conflict("The draft changed concurrently, the key conflicts or the document version differs."),
          "413": tooLarge(),
          "500": internalError(),
          "503": serviceUnavailable(
            "Docs v2 writes need an authorized transport that is not configured on this instance.",
          ),
        },
      };
    case "POST /api/artifacts/:id/doc-v2/apply":
      return {
        operationId: "applyDocV2Operations",
        summary: "Apply granular Docs v2 operations",
        description:
          "Applies one atomic batch of granular Docs v2 operations under baseSeq and idempotencyKey: JSON Doc v2 operations plus insert_markdown and replace_markdown converted through the Markdown adapter. set_attrs is partial and preserves omitted attributes and the nodeId under a fresh subtree guard. Writes require an authorized room transport; when none is configured the route refuses with unavailable/doc_v2_write_transport_required and writes nothing.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "DocV2ApplyRequest",
          required: true,
          description: "The base sequence, idempotency key and granular operations, including Markdown operations.",
        },
        responses: {
          "200": jsonResponse("The compact applied batch summary.", "DocV2Apply"),
          "400": invalidRequest("The body or an operation is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact, tab or node is unknown."),
          "409": conflict(
            "The base sequence is stale, the guard does not match, the key conflicts or the document version differs.",
          ),
          "413": tooLarge(),
          "500": internalError(),
          "503": serviceUnavailable(
            "Docs v2 writes need an authorized transport that is not configured on this instance.",
          ),
        },
      };
    case "PUT /api/artifacts/:id/document":
      return {
        operationId: "saveArtifactDocument",
        summary: "Save a document",
        description:
          "Appends a revision to a format 1 markdown document. Send the revision or sequence the edit is based on so a stale write is refused instead of overwriting newer work. A format 2 Docs v2 draft refuses this text write with version_mismatch and is edited through /api/v1/artifacts/{artifactId}/doc-v2/apply.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "SaveDocumentRequest",
          required: true,
          description: "The full document text and the revision or sequence it is based on.",
        },
        responses: {
          "200": jsonResponse("The saved revision.", "SavedDocument"),
          "400": invalidRequest("A required field, request id, sequence or tab id is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller can read but not edit the artifact.", "Error"),
          "404": notFound("The artifact or the tab is unknown."),
          "409": conflict("The artifact is not markdown, has no current revision, or the base revision is stale."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "PUT /api/artifacts/:id":
      return {
        operationId: "updateArtifactBytes",
        summary: "Replace artifact bytes",
        description:
          "Appends a revision for an html, canvas or deck artifact. expectedRevisionId is a compare-and-set guard: a stale value is a conflict, never an overwrite.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "UpdateArtifactRequest",
          required: true,
          description: "The complete bytes, the artifact kind and the revision this write is based on.",
        },
        responses: {
          "200": jsonResponse("The new revision.", "CreateArtifactResponse"),
          "400": invalidRequest("expectedRevisionId is missing, or the body does not match the schema."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is unknown, foreign or deleted."),
          "409": conflict("The artifact kind differs, or expectedRevisionId is stale (concurrent_commit)."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/revisions/:rid/restore":
      return {
        operationId: "restoreArtifactRevision",
        summary: "Restore a revision",
        description:
          "Appends the bytes of an old revision as a new revision. The restore is itself a revision and can be undone the same way.",
        tags: ["Revisions and bytes"],
        body: {
          schema: "RestoreRequest",
          required: true,
          description: "The current head revision the restore is based on, and an optional tab id.",
        },
        responses: {
          "200": jsonResponse("The restored revision.", "SavedRevision"),
          "400": invalidRequest("expectedRevisionId is missing or a tab id is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller can read but not edit the artifact.", "Error"),
          "404": notFound("The artifact, the revision or the tab is unknown."),
          "409": conflict("The artifact kind cannot be restored, the head is stale, or the tab is unpublished."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "DELETE /api/artifacts/:id":
      return {
        operationId: "deleteArtifact",
        summary: "Delete an artifact",
        description:
          "Soft-deletes an artifact owned by the token subject. Its public links stop resolving and it disappears from the library.",
        tags: ["Artifacts"],
        responses: {
          "200": ok(),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is unknown, already deleted or not owned by this account."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts":
      return {
        operationId: "createArtifact",
        summary: "Create an artifact",
        description:
          "Stores the document text as a new artifact and returns the ids of the artifact and its first revision. This route takes the whole document in one request.",
        tags: ["Artifacts"],
        body: {
          schema: "CreateArtifactRequest",
          required: true,
          description: "The complete document text, its kind and an optional title.",
        },
        responses: {
          "201": jsonResponse("The artifact and its first revision.", "CreateArtifactResponse"),
          "400": invalidRequest("The body is not JSON, does not match the schema, or text is empty (text_required)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "409": conflict("The write conflicts with another commit."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/comments/participants":
      return {
        operationId: "listCommentParticipants",
        summary: "List comment participants",
        description:
          "Returns the active accounts that own, authored, were mentioned in, were assigned to or read the comment threads of this artifact.",
        tags: ["Comments"],
        responses: {
          "200": jsonResponse("The comment participants.", "CommentParticipants"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments":
      return {
        operationId: "createComment",
        summary: "Create a comment",
        description:
          "Creates a root comment with an anchor and the current revision, or a reply with parentId. A reply never carries an anchor or a tab.",
        tags: ["Comments"],
        body: {
          schema: "CreateCommentRequest",
          required: true,
          description:
            "The comment body plus either an anchor and expectedRevisionId for a root, or parentId for a reply.",
        },
        responses: {
          "201": jsonResponse("The new comment id.", "CommentMutation"),
          "400": invalidRequest("The body, anchor, parent or revision is not acceptable."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse(
            "The caller cannot comment on this artifact, or an artboard source is unreadable.",
            "Error",
          ),
          "404": notFound("The artifact or the parent comment is unknown."),
          "409": conflict("There is no current revision, or expectedRevisionId is not the current one."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/scene/apply":
      return {
        operationId: "applySceneOperations",
        summary: "Apply scene operations",
        description:
          "Applies a batch of scene operations to the draft under a sequence and idempotency key. The previous batch is replayed when the key repeats. With an active generation session, generation.sessionId is required and only add_frame operations whose frame.id matches a distinct pending canvas reservation are accepted, honoring its planned placement; the response then adds stored and generation without publishing the historical revision.",
        tags: ["Scenes"],
        body: {
          schema: "SceneApplyRequest",
          required: true,
          description: "The operations, the base sequence and the idempotency key.",
        },
        responses: {
          "200": jsonResponse("The applied sequence and the resulting revision.", "SceneApply"),
          "400": invalidRequest("The body or one operation is invalid."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact, frame or node is unknown."),
          "409": conflict("The artifact is not a canvas or deck, or the base sequence is stale."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/resolve":
      return {
        operationId: "resolveComment",
        summary: "Resolve a comment",
        description: "Marks a root comment as resolved and records who resolved it.",
        tags: ["Comments"],
        responses: {
          "200": jsonResponse("The resolved comment id.", "CommentMutation"),
          "400": invalidRequest("The comment is a reply, not a root (root_required)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot resolve comments on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/unresolve":
      return {
        operationId: "unresolveComment",
        summary: "Reopen a comment",
        description: "Clears the resolved state of a root comment.",
        tags: ["Comments"],
        responses: {
          "200": jsonResponse("The reopened comment id.", "CommentMutation"),
          "400": invalidRequest("The comment is a reply, not a root (root_required)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot resolve comments on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "PATCH /api/artifacts/:id/comments/:cid":
      return {
        operationId: "updateComment",
        summary: "Edit a comment",
        description:
          "Replaces the body of a comment or reply authored by the caller, recalculates its mentions and records editedAt.",
        tags: ["Comments"],
        body: {
          schema: "UpdateCommentRequest",
          required: true,
          description: "The new body of the comment or reply.",
        },
        responses: {
          "200": jsonResponse("The edited comment id.", "CommentMutation"),
          "400": invalidRequest(
            "The body is missing, empty or mentions an unknown account (body_required, unknown_mention).",
          ),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller did not author this comment.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/assign":
      return {
        operationId: "assignComment",
        summary: "Assign a comment thread",
        description:
          "Sets or clears the assignee of a root comment. A non-null assignee must be an active account; assignment never grants artifact access.",
        tags: ["Comments"],
        body: {
          schema: "AssignCommentRequest",
          required: true,
          description: "The account id to assign, or null to leave the thread unassigned.",
        },
        responses: {
          "200": jsonResponse("The assigned comment id.", "CommentMutation"),
          "400": invalidRequest(
            "assigneeId is missing, unknown or not allowed on a reply (invalid_assignee, unknown_assignee, root_required).",
          ),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot comment on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/reactions":
      return {
        operationId: "reactToComment",
        summary: "Toggle a reaction",
        description: "Adds or removes the caller's reaction with the given emoji on a comment and returns the summary.",
        tags: ["Comments"],
        body: {
          schema: "CommentReactionRequest",
          required: true,
          description: "The emoji to toggle, up to 32 code points.",
        },
        responses: {
          "200": jsonResponse("The comment id and the summarized reactions.", "CommentReactions"),
          "400": invalidRequest("The emoji is missing or not acceptable (invalid_emoji)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot comment on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/read":
      return {
        operationId: "markCommentRead",
        summary: "Mark a comment thread read",
        description: "Records a read receipt for the caller on a root comment and its replies, or on one reply.",
        tags: ["Comments"],
        responses: {
          "200": jsonResponse("The read comment id.", "CommentMutation"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot comment on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/comments/:cid/relink":
      return {
        operationId: "relinkComment",
        summary: "Relink a comment anchor",
        description:
          "Moves a root doc-v2 comment anchor to a new target on the current draft, clearing its orphan state.",
        tags: ["Comments"],
        body: {
          schema: "RelinkCommentRequest",
          required: true,
          description: "The new doc-v2 anchor target.",
        },
        responses: {
          "200": jsonResponse("The relinked comment id.", "CommentMutation"),
          "400": invalidRequest(
            "The anchor is missing, invalid or does not match the current draft (invalid_anchor, unknown_node, anchor_mismatch).",
          ),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller cannot comment on this artifact.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "409": conflict("The tab has no doc-v2 draft or the comment is a reply (root_required)."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "DELETE /api/artifacts/:id/comments/:cid":
      return {
        operationId: "deleteComment",
        summary: "Delete a comment",
        description:
          "Deletes a comment. The artifact owner or the comment author may delete it; deleting a root also drops its replies.",
        tags: ["Comments"],
        responses: {
          "200": jsonResponse("The deleted comment id.", "CommentMutation"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "403_forbidden": jsonResponse("The caller is neither the artifact owner nor the comment author.", "Error"),
          "404": notFound("The artifact or the comment is unknown."),
          "500": internalError(),
        },
      };
    case "GET /api/links/resolve":
      return {
        operationId: "resolveLink",
        summary: "Resolve an artifact link",
        description:
          "Parses a viewer link and returns the artifact, the revision it addresses and the frame or page it targets.",
        tags: ["Links"],
        parameters: [queryParameter("link", "The viewer URL or artifact link to resolve.", { type: "string" })],
        responses: {
          "200": jsonResponse("The resolved link target.", "LinkResolution"),
          "400": invalidRequest("The link is malformed (invalid_link)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The link target is unknown, deleted or not visible."),
          "413": tooLarge(),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/shares":
      return {
        operationId: "listShares",
        summary: "List invitations",
        description:
          "Lists the accounts this artifact is shared with, oldest first, at most 200 rows. Each row carries its role.",
        tags: ["Sharing"],
        responses: {
          "200": jsonResponse("The invitations.", "ShareList"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is not owned by this account."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/shares":
      return {
        operationId: "createShare",
        summary: "Invite an account",
        description:
          "Grants access to an existing account on this instance with the chosen role, reader when role is omitted.",
        tags: ["Sharing"],
        body: {
          schema: "CreateShareRequest",
          required: true,
          description: "The email address of an existing account and an optional role.",
        },
        responses: {
          "201": jsonResponse("The new invitation.", "ShareGrant"),
          "400": invalidRequest(
            "The email is not plausible, the role is unknown (invalid_role), or the email belongs to the owner.",
          ),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is not yours, or no account has that address."),
          "409": conflict("That account already has access (already_shared)."),
          "500": internalError(),
        },
      };
    case "PATCH /api/artifacts/:id/shares/:cid":
      return {
        operationId: "updateShareRole",
        summary: "Change an invitation role",
        description: "Changes the role of an existing grant. The new role applies on the account's next request.",
        tags: ["Sharing"],
        body: {
          schema: "UpdateShareRoleRequest",
          required: true,
          description: "The new role: reader, commenter or editor.",
        },
        responses: {
          "200": jsonResponse("The updated invitation id and role.", "ShareRoleResponse"),
          "400": invalidRequest("role is not one of the accepted roles (invalid_role)."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the invitation is unknown."),
          "500": internalError(),
        },
      };
    case "DELETE /api/artifacts/:id/shares/:cid":
      return {
        operationId: "revokeShare",
        summary: "Revoke an invitation",
        description: "Removes a grant. The account loses access on its next request.",
        tags: ["Sharing"],
        responses: {
          "200": ok(),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the invitation is unknown."),
          "500": internalError(),
        },
      };
    case "GET /api/artifacts/:id/links":
      return {
        operationId: "listLinks",
        summary: "List public links",
        description:
          "Lists the public links of an artifact. The raw token and URL are never listed again after creation.",
        tags: ["Links"],
        responses: {
          "200": jsonResponse("The public links.", "LinkList"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact is not owned by this account."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/links":
      return {
        operationId: "createLink",
        summary: "Create a public link",
        description: "Creates a public link and returns its token and URL once. Only a SHA-256 of the token is stored.",
        tags: ["Links"],
        body: {
          schema: "CreateLinkRequest",
          required: false,
          description: "An optional revision id to pin the link to.",
        },
        responses: {
          "201": jsonResponse("The new link, including its one-time token and URL.", "LinkReveal"),
          "400": invalidRequest("pinnedRevisionId is not a revision id."),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the pinned revision is unknown."),
          "500": internalError(),
        },
      };
    case "POST /api/artifacts/:id/links/:cid/rotate":
      return {
        operationId: "rotateLink",
        summary: "Rotate a public link",
        description: "Revokes the old link and returns a successor in one step. The old URL stops resolving.",
        tags: ["Links"],
        responses: {
          "201": jsonResponse("The successor link, including its one-time token and URL.", "LinkReveal"),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the link is unknown."),
          "409": conflict("The link is already revoked."),
          "500": internalError(),
        },
      };
    case "DELETE /api/artifacts/:id/links/:cid":
      return {
        operationId: "revokeLink",
        summary: "Revoke a public link",
        description: "Revokes a public link. The URL stops resolving immediately.",
        tags: ["Links"],
        responses: {
          "200": ok(),
          "401": unauthorized(),
          "403": insufficientScope(),
          "404": notFound("The artifact or the link is unknown."),
          "409": conflict("The link is already revoked."),
          "500": internalError(),
        },
      };
    default:
      return null;
  }
};

const pathItem = (rulePath: string): JsonObject => {
  const path = publicPath(rulePath);
  const item: JsonObject = {};
  for (const rule of API_V1_RULES.filter((candidate) => candidate.path === rulePath)) {
    const operation = operationOf(rule.method, rulePath);
    if (operation === null) continue;
    const responses: JsonObject = {};
    for (const [status, response] of Object.entries(operation.responses)) {
      if (status.endsWith("_forbidden")) continue;
      responses[status] = response;
    }
    const forbidden = operation.responses["403_forbidden"];
    if (forbidden !== undefined) {
      responses["403"] = {
        description:
          "The token lacks the required scope (insufficient_scope), or the account may not perform this action (forbidden).",
        headers: { "WWW-Authenticate": challengeHeader },
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
      };
    }
    item[rule.method.toLowerCase()] = {
      operationId: operation.operationId,
      summary: operation.summary,
      description: operation.description,
      tags: operation.tags,
      security: [{ bearer: [rule.scope] }],
      "x-required-scope": rule.scope,
      parameters: [...pathParameters(path), ...(operation.parameters ?? [])],
      ...(operation.body === undefined
        ? {}
        : {
            requestBody: {
              required: operation.body.required,
              description: operation.body.description,
              content: {
                "application/json": { schema: { $ref: `#/components/schemas/${operation.body.schema}` } },
              },
            },
          }),
      responses,
    };
  }
  return item;
};

const buildPaths = (): JsonObject => {
  const paths: JsonObject = {};
  for (const rule of API_V1_RULES) {
    const path = publicPath(rule.path);
    paths[path] ??= pathItem(rule.path);
  }
  return paths;
};

export function buildOpenApiDocument(): JsonObject {
  return {
    openapi: "3.1.0",
    info: {
      title: "Artiflow HTTP API",
      version: "1.0.0",
      description:
        "The public JSON API every Artiflow instance serves under /api/v1. Requests authenticate with an OAuth 2.1 bearer token issued by the same instance.",
    },
    servers: [
      {
        url: "{origin}/api/v1",
        variables: {
          origin: {
            default: "https://artifacts.example.com",
            description: "Your Artiflow instance origin",
          },
        },
      },
    ],
    tags: [
      { name: "Artifacts", description: "Create, list, read and delete artifacts." },
      { name: "Revisions and bytes", description: "Read and write artifact bytes, documents and revisions." },
      { name: "Comments", description: "Read and write comment threads." },
      { name: "Scenes", description: "Read and edit canvas and deck scenes." },
      { name: "Generation", description: "Start, read and update progressive generation sessions." },
      { name: "Sharing", description: "Invite accounts to an artifact." },
      { name: "Links", description: "Create, resolve and revoke public links." },
    ],
    paths: buildPaths(),
    components: {
      securitySchemes: {
        bearer: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description:
            "An OAuth 2.1 access token issued by the instance for the /api/v1 resource. See /docs/api/authentication/.",
        },
      },
      schemas,
    },
  };
}

export const openApiOperationPath = publicPath;
