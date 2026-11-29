import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  anchorIsCurrent,
  artboardAnchorNeedsRedactionOf,
  artboardAnchorRefusalOf,
  artboardAnchorSourceIdOf,
  pinnedArtboardAnchorSourceOf,
  sourceArtboardIdentitiesOf,
  type ArtboardIdentity,
  type ArtboardPointAnchor,
} from "@artiflow/domain/comment-anchors";
import type { Scene, SceneV2 } from "@artiflow/domain/scene";

import { artboardIdentitiesOf } from "../apps/api/src/viewer/render-scene.ts";

const HTML = '<!doctype html>\n<html><body><h1 id="hero">Hi</h1></body></html>';
const REVISION = "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70";
const SOURCE = "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11";

const digestOf = (html: string): string => createHash("sha256").update(html, "utf8").digest("hex");
const DIGEST = digestOf(HTML);

const inlineAnchor = (overrides: Partial<ArtboardPointAnchor> = {}): ArtboardPointAnchor => ({
  kind: "artboard-point",
  boardId: "a",
  htmlDigest: DIGEST,
  selector: "#hero",
  textHint: "",
  x: 0.5,
  y: 0.5,
  viewportWidth: 390,
  ...overrides,
});

const sourceAnchor = (overrides: Partial<ArtboardPointAnchor> = {}): ArtboardPointAnchor => ({
  kind: "artboard-point",
  boardId: "a",
  revisionId: REVISION,
  selector: "#hero",
  textHint: "",
  x: 0.5,
  y: 0.5,
  viewportWidth: 390,
  ...overrides,
});

const INLINE: ArtboardIdentity = { kind: "inline", htmlDigest: DIGEST };
const SOURCE_IDENTITY: ArtboardIdentity = { kind: "source", artifactId: SOURCE, revisionId: REVISION };

test("an inline artboard anchor is well formed only with exactly one identity", () => {
  assert.equal(anchorIsCurrent("canvas", "", inlineAnchor()), true);
  assert.equal(anchorIsCurrent("canvas", "", sourceAnchor()), true);
  assert.equal(anchorIsCurrent("canvas", "", inlineAnchor({ revisionId: REVISION })), false);
  assert.equal(anchorIsCurrent("canvas", "", inlineAnchor({ htmlDigest: undefined })), false);
  assert.equal(anchorIsCurrent("canvas", "", inlineAnchor({ htmlDigest: "not-a-digest" })), false);
  assert.equal(anchorIsCurrent("canvas", "", inlineAnchor({ selector: "", textHint: "" })), false);
});

test("an inline anchor is current only while the html digest matches", () => {
  assert.equal(artboardAnchorRefusalOf(INLINE, inlineAnchor()), null);
  assert.equal(artboardAnchorRefusalOf(INLINE, inlineAnchor({ htmlDigest: digestOf("changed") })), "revision_mismatch");
  assert.equal(artboardAnchorRefusalOf(INLINE, sourceAnchor()), "unknown_source");
  assert.equal(artboardAnchorRefusalOf(undefined, inlineAnchor()), "unknown_frame");
});

test("v1 anchors keep comparing the pinned source revision", () => {
  assert.equal(artboardAnchorRefusalOf(SOURCE_IDENTITY, sourceAnchor()), null);
  assert.equal(artboardAnchorRefusalOf(SOURCE_IDENTITY, sourceAnchor({ revisionId: "other" })), "revision_mismatch");
  assert.equal(artboardAnchorRefusalOf(SOURCE_IDENTITY, inlineAnchor()), "revision_mismatch");
});

test("an inline proposal is never redacted: its html travels with the design", () => {
  const never = (): boolean => false;
  assert.equal(artboardAnchorNeedsRedactionOf(INLINE, inlineAnchor(), never), false);
  assert.equal(artboardAnchorNeedsRedactionOf(SOURCE_IDENTITY, sourceAnchor(), never), true);
  assert.equal(
    artboardAnchorNeedsRedactionOf(SOURCE_IDENTITY, sourceAnchor(), () => true),
    false,
  );
  assert.equal(
    artboardAnchorNeedsRedactionOf(undefined, inlineAnchor(), () => true),
    true,
  );
});

test("only a source identity names another artifact", () => {
  assert.equal(artboardAnchorSourceIdOf(INLINE), null);
  assert.equal(artboardAnchorSourceIdOf(SOURCE_IDENTITY), SOURCE);
  assert.equal(artboardAnchorSourceIdOf(undefined), null);
  assert.equal(pinnedArtboardAnchorSourceOf(SOURCE_IDENTITY, sourceAnchor()), SOURCE);
  assert.equal(pinnedArtboardAnchorSourceOf(SOURCE_IDENTITY, sourceAnchor({ revisionId: "other" })), null);
  assert.equal(pinnedArtboardAnchorSourceOf(INLINE, inlineAnchor()), null);
});

test("v1 scenes still yield source identities and v2 scenes yield html digests", () => {
  const legacy: Scene = {
    formatVersion: 1,
    frames: [
      {
        id: "a",
        name: "A",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        source: { artifactId: SOURCE, revisionId: REVISION, mode: "fixed" },
      },
    ],
  };
  assert.deepEqual(sourceArtboardIdentitiesOf(legacy).a, {
    kind: "source",
    artifactId: SOURCE,
    revisionId: REVISION,
  });
  const inline: SceneV2 = {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    frames: [{ id: "a", name: "A", x: 0, y: 0, w: 390, h: 640, html: HTML, mode: "fluid", page: "page-1" }],
  };
  const identities = artboardIdentitiesOf(inline);
  assert.deepEqual(identities.a, { kind: "inline", mode: "fluid", htmlDigest: DIGEST });
  assert.equal(artboardAnchorRefusalOf(identities.a, inlineAnchor()), null);
  assert.equal(
    artboardAnchorNeedsRedactionOf(identities.a, inlineAnchor(), () => false),
    false,
  );
});
