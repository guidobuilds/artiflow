import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COMMENT_ANCHOR_KINDS,
  MAX_COMMENT_QUOTE,
  commentAnchorSchema,
  createCommentRequestSchema,
  textRangeAnchorSchema,
} from "@artiflow/contracts/comments";
import {
  ANCHOR_KINDS_BY_DOCUMENT,
  acceptsSceneAnchors,
  anchorIsCurrent,
  anchorKindAllowed,
  anchorShapeIsValid,
  artboardAnchorIsOrphaned,
  artboardAnchorNeedsRedaction,
  artboardAnchorRefusal,
  artboardAnchorSourceId,
  pinnedArtboardAnchorSource,
  isArtboardAnchor,
  isInteriorAnchor,
  isSceneAnchor,
  sceneAnchorIsOrphaned,
  sceneAnchorRefusal,
  type ArtboardPointAnchor,
  type BoardPointAnchor,
  type InteriorPointAnchor,
  type SlidePointAnchor,
} from "@artiflow/domain/comment-anchors";
import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { anchorKindsFor } from "@artiflow/domain/kinds";

const textRange = { kind: "text-range", startLine: 1, startCol: 4, endLine: 1, endCol: 9, quotedText: "Hello" };
const blockAnchor = { kind: "block", blockId: "b_hello", offset: 0, quotedText: "Hello" };
const element = {
  kind: "element",
  selector: "main > p:nth-child(2)",
  point: { x: 0.25, y: 0.75 },
  textHint: "Hello",
  viewportWidth: 800,
};
const pagePoint = { kind: "page-point", x: 0.5, y: 420, viewportWidth: 800 };
const boardPoint: BoardPointAnchor = {
  kind: "board-point",
  boardId: "frame-home",
  nodeId: "node-live",
  x: 0.25,
  y: 0.5,
};
const slidePoint: SlidePointAnchor = {
  kind: "slide-point",
  slideId: "slide-one",
  nodeId: "node-live",
  x: 0.5,
  y: 0.5,
};
const artboardPoint: ArtboardPointAnchor = {
  kind: "artboard-point",
  boardId: "frame-home",
  revisionId: "revision-7",
  selector: 'button[data-testid="cta"]',
  textHint: "Start free",
  x: 0.4,
  y: 0.6,
  viewportWidth: 1280,
};
const interiorPoint: InteriorPointAnchor = {
  kind: "interior-point",
  frameId: "frame-home",
  nodeId: "0/1/2",
  tag: "h1",
  digest: "0123456789abcdef",
  point: { x: 0.4, y: 0.6 },
};
const docV2Text = {
  kind: "doc-v2",
  tabId: "main",
  nodeId: `n_${"1".repeat(32)}`,
  targetKind: "text",
  start: 4,
  end: 11,
  quotedText: "palabra",
};
const docV2Line = {
  kind: "doc-v2",
  tabId: "main",
  nodeId: `n_${"2".repeat(32)}`,
  targetKind: "line",
  line: 2,
  start: 0,
  end: 11,
  quotedText: "const x = 1",
};
const docV2Cell = {
  kind: "doc-v2",
  tabId: "main",
  nodeId: `n_${"3".repeat(32)}`,
  targetKind: "cell",
  quotedText: "$15.000",
};
const docV2Image = {
  kind: "doc-v2",
  tabId: "main",
  nodeId: `n_${"4".repeat(32)}`,
  targetKind: "image",
  region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
  quotedText: "Cafeteria facade",
};
const artboardScene: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "frame-home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [],
      source: { artifactId: "artifact-source", revisionId: "revision-7", mode: "fixed" },
    },
    {
      id: "frame-away",
      name: "Away",
      x: 400,
      y: 0,
      w: 200,
      h: 200,
      nodes: [],
      source: { artifactId: "artifact-other", revisionId: "revision-9", mode: "fluid" },
    },
  ],
};
const scene: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      id: "frame-home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      nodes: [{ id: "node-live", type: "rect", x: 40, y: 20, w: 100, h: 60, fill: "#ffffff" }],
    },
    {
      id: "frame-away",
      name: "Away",
      x: 400,
      y: 0,
      w: 200,
      h: 200,
      nodes: [{ id: "node-away", type: "rect", x: 10, y: 10, w: 50, h: 50, fill: "#000000" }],
    },
  ],
};

const anchorIssues = (value: unknown): string[] => (commentAnchorSchema.safeParse(value).success ? [] : ["rejected"]);
const createIssues = (value: unknown): string[] =>
  createCommentRequestSchema.safeParse(value).error?.issues.map((issue) => String(issue.message)) ?? [];
const revisionId = "55555555-5555-4555-8555-555555555555";

test("every anchor kind parses a well-formed instance", () => {
  for (const anchor of [
    textRange,
    blockAnchor,
    element,
    pagePoint,
    boardPoint,
    slidePoint,
    artboardPoint,
    interiorPoint,
    docV2Text,
    docV2Line,
    docV2Cell,
    docV2Image,
  ])
    assert.deepEqual(anchorIssues(anchor), []);
  assert.deepEqual([...COMMENT_ANCHOR_KINDS].sort(), [
    "artboard-point",
    "block",
    "board-point",
    "doc-v2",
    "element",
    "interior-point",
    "page-point",
    "slide-point",
    "text-range",
  ]);
});

test("malformed text-range anchors are rejected", () => {
  assert.deepEqual(anchorIssues({ ...textRange, endLine: 0 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...textRange, startLine: 2, endLine: 1 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...textRange, startCol: 1.5 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...textRange, quotedText: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...textRange, quotedText: "x".repeat(MAX_COMMENT_QUOTE + 1) }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...textRange, quotedText: undefined }), ["rejected"]);
});

test("an element anchor needs a locator but not necessarily a selector", () => {
  assert.deepEqual(anchorIssues({ ...element, selector: "" }), []);
  assert.deepEqual(anchorIssues({ ...element, selector: "", textHint: "Visible text" }), []);
  assert.deepEqual(anchorIssues({ ...element, selector: "", textHint: "" }), ["rejected"]);
  assert.equal(anchorShapeIsValid({ ...element, selector: "", textHint: "Visible text" }), true);
  assert.equal(anchorShapeIsValid({ ...element, selector: "", textHint: "" }), false);
});

test("malformed element anchors are rejected", () => {
  assert.deepEqual(anchorIssues({ ...element, selector: "x".repeat(513) }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, point: { x: 1.5, y: 0.5 } }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, point: { x: 0.5, y: -0.1 } }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, textHint: "x".repeat(121) }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, textHint: undefined }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, viewportWidth: 0 }), ["rejected"]);
});

test("malformed positional anchors are rejected", () => {
  assert.deepEqual(anchorIssues({ ...pagePoint, x: 1.5 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...pagePoint, y: -1 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...pagePoint, viewportWidth: 1.5 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...boardPoint, boardId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...boardPoint, nodeId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...boardPoint, x: Number.NaN }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...slidePoint, slideId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...slidePoint, nodeId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...element, kind: "text-range" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ kind: "unknown" }), ["rejected"]);
});

test("a block anchor needs a block id, a non-negative whole offset and a quote", () => {
  assert.deepEqual(anchorIssues(blockAnchor), []);
  assert.deepEqual(anchorIssues({ ...blockAnchor, offset: 0 }), []);
  assert.deepEqual(anchorIssues({ ...blockAnchor, offset: -1 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...blockAnchor, offset: 1.5 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...blockAnchor, offset: undefined }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...blockAnchor, blockId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...blockAnchor, quotedText: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...blockAnchor, quotedText: "x".repeat(MAX_COMMENT_QUOTE + 1) }), ["rejected"]);
  assert.deepEqual(createIssues({ anchor: blockAnchor, body: "b", expectedRevisionId: revisionId }), []);
});

test("create requests require an anchor and the revision on roots and refuse anchors on replies", () => {
  assert.deepEqual(createIssues({ anchor: textRange, body: "b", expectedRevisionId: revisionId }), []);
  assert.deepEqual(createIssues({ anchor: element, body: "b", expectedRevisionId: revisionId }), []);
  assert.deepEqual(createIssues({ body: "b", expectedRevisionId: revisionId }), ["root_requires_anchor"]);
  assert.deepEqual(createIssues({ anchor: textRange, body: "b" }), ["expected_revision_required"]);
  for (const blank of ["", "   ", "\t\n"]) {
    assert.equal(
      createCommentRequestSchema.safeParse({ anchor: textRange, body: "b", expectedRevisionId: blank }).success,
      false,
      `${JSON.stringify(blank)} names no revision`,
    );
  }
  assert.deepEqual(createIssues({ anchor: textRange, body: "b", expectedRevisionId: revisionId, parentId: "p" }), [
    "reply_has_no_anchor",
  ]);
  assert.deepEqual(createIssues({ body: "b", parentId: "p" }), [], "a reply names no revision and still validates");
  assert.deepEqual(
    createIssues({ body: "b", parentId: "p", expectedRevisionId: revisionId }),
    [],
    "a reply that carries one is not refused: replies are unaffected",
  );
});

test("doc-v2 anchors parse text, line, cell and image regions and refuse bad shapes", () => {
  assert.equal(anchorShapeIsValid(docV2Text), true);
  assert.equal(anchorShapeIsValid(docV2Line), true);
  assert.equal(anchorShapeIsValid(docV2Cell), true);
  assert.equal(anchorShapeIsValid(docV2Image), true);
  assert.deepEqual(anchorIssues({ ...docV2Text, quotedText: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...docV2Text, start: 10, end: 4 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...docV2Text, nodeId: "not-a-node" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...docV2Line, line: undefined }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...docV2Image, region: { x: 0.9, y: 0, width: 0.3, height: 0.2 } }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...docV2Image, region: { x: 0, y: 0, width: 0, height: 0.2 } }), ["rejected"]);
  assert.equal(anchorShapeIsValid({ ...docV2Image, region: { x: 0.1, y: 0.2, width: 0, height: 0.4 } }), false);
  assert.deepEqual(createIssues({ anchor: docV2Cell, body: "b" }), [], "a v2 anchor does not need a v1 revision");
  assert.deepEqual(createIssues({ anchor: docV2Cell, body: "b", mentionIds: ["user-1"] }), []);
  assert.deepEqual(createIssues({ anchor: docV2Cell, body: "b", mentionIds: ["x".repeat(300)] }), []);
});

test("the registry maps document kinds to accepted anchor kinds", () => {
  assert.deepEqual(ANCHOR_KINDS_BY_DOCUMENT.markdown, ["text-range", "block", "doc-v2"]);
  assert.equal(anchorKindAllowed("markdown", "block"), true);
  assert.deepEqual(ANCHOR_KINDS_BY_DOCUMENT.html, ["element", "page-point"]);
  assert.deepEqual(ANCHOR_KINDS_BY_DOCUMENT.canvas, ["board-point", "artboard-point", "interior-point"]);
  assert.deepEqual(ANCHOR_KINDS_BY_DOCUMENT.deck, ["slide-point", "artboard-point"]);
  assert.equal(anchorKindAllowed("canvas", "interior-point"), true, "a canvas names elements inside a live artboard");
  assert.equal(anchorKindAllowed("deck", "interior-point"), false, "a deck holds slides, not editable artboards");
  assert.equal(anchorKindAllowed("markdown", "text-range"), true);
  assert.equal(anchorKindAllowed("markdown", "element"), false);
  assert.equal(anchorKindAllowed("html", "page-point"), true);
  assert.equal(anchorKindAllowed("html", "text-range"), false);
  assert.equal(anchorKindAllowed("canvas", "board-point"), true);
  assert.equal(anchorKindAllowed("canvas", "slide-point"), false, "a canvas names a node, not a slide");
  assert.equal(anchorKindAllowed("canvas", "artboard-point"), true);
  assert.equal(anchorKindAllowed("deck", "slide-point"), true, "a deck names a slide");
  assert.equal(anchorKindAllowed("deck", "artboard-point"), true, "a deck names an HTML slide artboard");
  assert.equal(anchorKindAllowed("deck", "board-point"), false, "a deck holds slides, not canvas boards");
  assert.equal(anchorKindAllowed("html", "artboard-point"), false);
  assert.equal(anchorKindAllowed("pdf", "text-range"), false);
});

test("a board-point is a normalized point inside the node it names", () => {
  assert.deepEqual(anchorIssues(boardPoint), []);
  assert.deepEqual(anchorIssues(slidePoint), []);
  for (const x of [1.5, -0.1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.deepEqual(anchorIssues({ ...boardPoint, x }), ["rejected"], `x ${String(x)} is outside 0..1`);
  assert.deepEqual(anchorIssues({ ...boardPoint, y: 2 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...boardPoint, nodeId: undefined }), ["rejected"]);
  assert.equal(anchorShapeIsValid(boardPoint), true);
  assert.equal(anchorShapeIsValid({ ...boardPoint, nodeId: "" }), false);
  assert.equal(anchorShapeIsValid({ ...boardPoint, x: 1.5 }), false);
  assert.equal(anchorShapeIsValid({ ...slidePoint, nodeId: "" }), false);
  assert.equal(anchorShapeIsValid({ ...slidePoint, y: Number.POSITIVE_INFINITY }), false);
});

test("a scene anchor resolves against the frame that holds its node", () => {
  assert.equal(acceptsSceneAnchors("canvas"), true);
  assert.equal(acceptsSceneAnchors("deck"), true);
  assert.equal(acceptsSceneAnchors("markdown"), false);
  assert.equal(acceptsSceneAnchors("html"), false);
  assert.equal(acceptsSceneAnchors("pdf"), false);
  assert.equal(isSceneAnchor(boardPoint), true);
  assert.equal(isSceneAnchor(slidePoint), true);
  assert.equal(isSceneAnchor(pagePoint), false);
  assert.equal(isSceneAnchor(null), false);
  assert.equal(sceneAnchorRefusal(scene, boardPoint), null, "the node is in the frame the anchor names");
  assert.equal(sceneAnchorRefusal(scene, { ...boardPoint, nodeId: "node-missing" }), "unknown_node");
  assert.equal(sceneAnchorRefusal(scene, { ...boardPoint, boardId: "frame-missing" }), "unknown_node");
  assert.equal(
    sceneAnchorRefusal(scene, { ...boardPoint, nodeId: "node-away" }),
    "unknown_node",
    "a node that lives in another frame does not resolve",
  );
  assert.equal(sceneAnchorIsOrphaned(scene, boardPoint), false);
  assert.equal(sceneAnchorIsOrphaned(scene, { ...boardPoint, nodeId: "node-missing" }), true);
  assert.equal(sceneAnchorIsOrphaned(scene, pagePoint), false, "an anchor that names no node is never orphaned");
  assert.equal(sceneAnchorIsOrphaned(scene, null), false);
});

test("every anchor kind a canvas accepts names a scene node or a live artboard", () => {
  for (const anchor of anchorKindsFor("canvas"))
    assert.equal(
      isSceneAnchor({ kind: anchor }) || isArtboardAnchor({ kind: anchor }) || isInteriorAnchor({ kind: anchor }),
      true,
      `${anchor} is a canvas anchor`,
    );
});

test("every anchor kind a deck accepts names a slide node or an HTML slide artboard", () => {
  for (const anchor of anchorKindsFor("deck"))
    assert.equal(
      isSceneAnchor({ kind: anchor }) || isArtboardAnchor({ kind: anchor }),
      true,
      `${anchor} is a deck anchor`,
    );
});

test("an interior anchor names its frame, the element path, the content digest and a point inside it", () => {
  assert.deepEqual(anchorIssues(interiorPoint), []);
  assert.deepEqual(anchorIssues({ ...interiorPoint, point: { x: 1.4, y: 0.5 } }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...interiorPoint, digest: "not-a-digest" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...interiorPoint, nodeId: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...interiorPoint, tag: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...interiorPoint, tag: undefined }), ["rejected"]);
  assert.equal(anchorShapeIsValid(interiorPoint), true);
  assert.equal(anchorShapeIsValid({ ...interiorPoint, digest: "0123456789ABCDEF" }), false);
});

test("an artboard anchor names its frame, the pinned source revision and the selection", () => {
  assert.deepEqual(anchorIssues(artboardPoint), []);
  assert.deepEqual(anchorIssues({ ...artboardPoint, selector: "", textHint: "" }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...artboardPoint, x: 1.4 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...artboardPoint, viewportWidth: 0 }), ["rejected"]);
  assert.deepEqual(anchorIssues({ ...artboardPoint, revisionId: undefined }), ["rejected"]);
  assert.equal(anchorShapeIsValid(artboardPoint), true);
  assert.equal(anchorShapeIsValid({ ...artboardPoint, boardId: "" }), false);
  assert.equal(anchorShapeIsValid({ ...artboardPoint, selector: "", textHint: "" }), false);
});

test("the redaction rule fails closed when the anchor cannot name a readable source", () => {
  const readable = () => true;
  const unreadable = () => false;
  assert.equal(artboardAnchorNeedsRedaction(null, artboardPoint, readable), true, "no scene means no proof");
  assert.equal(
    artboardAnchorNeedsRedaction({ ...artboardScene, frames: [] }, artboardPoint, readable),
    true,
    "a frame that no longer exists cannot prove the reader saw the source",
  );
  assert.equal(
    artboardAnchorNeedsRedaction({ ...artboardScene, frames: [scene.frames[1]!] }, artboardPoint, readable),
    true,
    "a frame without an artboard cannot prove it either",
  );
  const repinned = {
    ...artboardScene,
    frames: [
      { ...artboardScene.frames[0]!, source: { ...artboardScene.frames[0]!.source!, revisionId: "revision-9" } },
    ],
  };
  assert.equal(
    artboardAnchorNeedsRedaction(repinned, artboardPoint, unreadable),
    true,
    "a moved pin with an unreadable source is redacted",
  );
  assert.equal(
    artboardAnchorNeedsRedaction(repinned, artboardPoint, readable),
    false,
    "a moved pin is not redacted from a reader who can read the source",
  );
  assert.equal(artboardAnchorNeedsRedaction(artboardScene, artboardPoint, readable), false);
  assert.equal(artboardAnchorNeedsRedaction(artboardScene, artboardPoint, unreadable), true);
});

test("the unpinned resolver names the source the frame points at, and the pinned one still refuses a mismatch", () => {
  assert.equal(artboardAnchorSourceId(artboardScene, artboardPoint), "artifact-source");
  assert.equal(pinnedArtboardAnchorSource(artboardScene, artboardPoint), "artifact-source");
  assert.equal(
    pinnedArtboardAnchorSource(artboardScene, { ...artboardPoint, revisionId: "revision-9" }),
    null,
    "the validating resolver keeps refusing a revision the frame no longer pins",
  );
  assert.equal(
    artboardAnchorSourceId(artboardScene, { ...artboardPoint, revisionId: "revision-9" }),
    "artifact-source",
    "the redaction resolver ignores the revision on purpose",
  );
  assert.equal(artboardAnchorSourceId(artboardScene, { ...artboardPoint, boardId: "frame-missing" }), null);
});

test("an artboard anchor resolves against the frame and the revision it pinned", () => {
  assert.equal(isArtboardAnchor(artboardPoint), true);
  assert.equal(isArtboardAnchor(boardPoint), false);
  assert.equal(isSceneAnchor(artboardPoint), false, "a live artboard is not a scene node");
  assert.equal(artboardAnchorRefusal(artboardScene, artboardPoint), null);
  assert.equal(artboardAnchorRefusal(artboardScene, { ...artboardPoint, boardId: "frame-missing" }), "unknown_frame");
  assert.equal(
    artboardAnchorRefusal(artboardScene, { ...artboardPoint, revisionId: "revision-8" }),
    "revision_mismatch",
    "a request pinned to another revision needs a new target",
  );
  assert.equal(artboardAnchorRefusal(scene, artboardPoint), "unknown_source", "a plain frame has no artboard");
  assert.equal(artboardAnchorIsOrphaned(artboardScene, artboardPoint), false);
  assert.equal(artboardAnchorIsOrphaned(artboardScene, { ...artboardPoint, revisionId: "revision-8" }), true);
});

test("shape validation accepts stored anchors and refuses junk", () => {
  for (const anchor of [textRange, element, pagePoint, boardPoint, slidePoint, artboardPoint])
    assert.equal(anchorShapeIsValid(anchor), true);
  assert.equal(anchorShapeIsValid(null), false);
  assert.equal(
    anchorShapeIsValid({ kind: "text-range", startLine: 0, startCol: 1, endLine: 1, endCol: 2, quotedText: "x" }),
    false,
  );
  assert.equal(
    anchorShapeIsValid({ kind: "element", selector: "p", point: { x: 2, y: 0 }, textHint: "", viewportWidth: 1 }),
    false,
  );
  assert.equal(anchorShapeIsValid({ kind: "unknown" }), false);
});

test("text-range currency keeps the exact-match rule; other kinds only validate shape", () => {
  assert.equal(anchorIsCurrent("markdown", "Hi Hello there", textRange), true);
  assert.equal(anchorIsCurrent("markdown", "Hi Changed there", textRange), false);
  assert.equal(anchorIsCurrent("markdown", "Hello", element), false);
  assert.equal(anchorIsCurrent("html", "", element), true);
  assert.equal(anchorIsCurrent("html", "", pagePoint), true);
  assert.equal(anchorIsCurrent("html", "", textRange), false);
  assert.equal(anchorIsCurrent("markdown", "Hello", { ...element, selector: "" }), false);
  assert.equal(textRangeAnchorSchema.safeParse(textRange).success, true);
});
