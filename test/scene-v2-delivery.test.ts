import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import type { DeliveryStatus, SceneV2 } from "@artiflow/domain/scene";

import { withDocumentPolicy } from "../apps/api/src/viewer/artifact.ts";
import {
  DELIVERY_MANIFEST_FORMAT,
  deliveryManifestOf,
  deliveryRefusalOf,
  renderDeliveryDocument,
  type DeliveryDocumentInput,
} from "../apps/api/src/viewer/views/delivery.ts";

const HTML_A = "<!doctype html>\n<html><body><h1>Caf\u00e9</h1></body></html>";
const HTML_B = "<!doctype html>\n<html><body><h1>Checkout</h1></body></html>";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

const inlineScene = (statuses: readonly (DeliveryStatus | undefined)[]): SceneV2 => {
  const html = [HTML_A, HTML_B];
  return {
    formatVersion: 2,
    pages: [{ id: "page-1", name: "One" }],
    delivery: { startFrameId: "home", notes: "Home is approved." },
    frames: statuses.map((status, index) => ({
      id: index === 0 ? "home" : "checkout",
      name: index === 0 ? "Home" : "Checkout",
      x: index * 400,
      y: 0,
      w: 390,
      h: 640,
      html: html[index] as string,
      mode: index === 0 ? ("fixed" as const) : ("fluid" as const),
      page: "page-1",
      ...(status === undefined ? {} : { delivery: status }),
    })),
  } as SceneV2;
};

const inputOf = (scene: SceneV2 = inlineScene(["approved", "exploratory"])): DeliveryDocumentInput => ({
  artifactId: "22222222-2222-4222-8222-222222222222",
  title: "Onboarding",
  scene,
  revisionId: "33333333-3333-4333-8333-333333333333",
  revisionNumber: 4,
  seq: 9,
  artboards: {},
  digests: {},
});

const manifestOf = (html: string): Record<string, unknown> => {
  const match = /<script type="application\/json" id="artiflow-delivery-manifest">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match !== null, "the delivery carries a manifest");
  return JSON.parse((match[1] as string).replaceAll("\\u003c", "<")) as Record<string, unknown>;
};

const dataUrlOf = (html: string, frameId: string): string | null => {
  const start = html.indexOf(`id="frame-${frameId}"`);
  assert.ok(start >= 0, `frame ${frameId} is delivered`);
  const tag = html.slice(start, html.indexOf("</article>", start));
  const match = /src="data:text\/html;charset=utf-8;base64,([A-Za-z0-9+/=]+)"/.exec(tag);
  return match === null ? null : Buffer.from(match[1] as string, "base64").toString("utf8");
};

test("the manifest names inline artboards by their html digest, not by another artifact", () => {
  const manifest = deliveryManifestOf(inputOf());
  assert.equal(manifest.format, DELIVERY_MANIFEST_FORMAT);
  assert.deepEqual(manifest.frames, [
    {
      frameId: "home",
      name: "Home",
      status: "approved",
      source: null,
      htmlSha256: sha256(HTML_A),
    },
    {
      frameId: "checkout",
      name: "Checkout",
      status: "exploratory",
      source: null,
      htmlSha256: sha256(HTML_B),
    },
  ]);
});

test("the delivered copy seals the inline html without reading any artifact", () => {
  const html = renderDeliveryDocument(inputOf());
  assert.equal(dataUrlOf(html, "home"), withDocumentPolicy(HTML_A));
  assert.equal(dataUrlOf(html, "checkout"), withDocumentPolicy(HTML_B));
  assert.equal(html.includes("http://"), false);
  assert.equal(html.includes("https://"), false);
  const manifest = manifestOf(html);
  const frames = manifest.frames as Record<string, unknown>[];
  assert.equal(frames[0]?.htmlSha256, sha256(HTML_A));
  assert.equal(frames[0]?.source, null);
});

test("a fixed inline artboard keeps its width and a fluid one opens at the delivery viewport", () => {
  const html = renderDeliveryDocument(inputOf());
  const articleOf = (frameId: string): string => {
    const start = html.indexOf(`id="frame-${frameId}"`);
    return html.slice(start, html.indexOf("</article>", start));
  };
  const home = articleOf("home");
  const checkout = articleOf("checkout");
  assert.equal(/width="390"/.test(home), true);
  assert.equal(/width="1280"/.test(checkout), true);
});

test("an included frame without html is refused with its frame id", () => {
  const broken = inlineScene(["approved"]);
  const frames = broken.frames as unknown as Record<string, unknown>[];
  frames[0] = { ...frames[0], html: "" };
  const refusal = deliveryRefusalOf(inputOf(broken as SceneV2));
  assert.deepEqual(refusal, { ok: false, reason: "frame_without_html", frameId: "home" });
});

test("an included v1 frame whose source never resolved is refused instead of sealed empty", () => {
  const scene = {
    formatVersion: 1,
    frames: [
      {
        id: "home",
        name: "Home",
        x: 0,
        y: 0,
        w: 390,
        h: 640,
        nodes: [],
        delivery: "approved" as const,
        source: {
          artifactId: "0d5b0f6a-3f2b-4b4a-9a44-6a2f4a1f7c11",
          revisionId: "8f0d9c2e-51a4-4cbb-9a0e-2f3c4d5e6f70",
          mode: "fixed" as const,
        },
      },
    ],
  };
  const refusal = deliveryRefusalOf(inputOf(scene as never));
  assert.deepEqual(refusal, { ok: false, reason: "frame_without_html", frameId: "home" });
});

test("a delivery with no marked inline frame stays valid and empty", () => {
  const input = inputOf(inlineScene([undefined, undefined]));
  assert.equal(deliveryRefusalOf(input), null);
  const manifest = deliveryManifestOf(input);
  assert.deepEqual(manifest.frames, []);
  assert.equal(renderDeliveryDocument(input).includes("This delivery carries no marked frame yet."), true);
});
