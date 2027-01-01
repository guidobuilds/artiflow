import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  createPreviewAssetToken,
  verifyPreviewAssetToken,
} from "../apps/api/src/application/public-links/preview-token.ts";

const SECRET = "preview-token-test-secret";
const ARTIFACT_ID = "artifact-1";
const DIGEST = "a".repeat(64);

const signedPayload = (payload: unknown): string => {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", SECRET).update(`preview-asset:${encoded}`).digest("base64url");
  return `${encoded}.${signature}`;
};

test("a grant with an embed session id round trips and carries it as s", () => {
  const embedSessionId = randomUUID();
  const token = createPreviewAssetToken(SECRET, {
    artifactId: ARTIFACT_ID,
    digests: [DIGEST],
    linkId: null,
    embedSessionId,
  });
  assert.ok(token.length > 0);
  const payload = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(payload.s, embedSessionId);
  const verified = verifyPreviewAssetToken(SECRET, token);
  assert.deepEqual(verified, {
    artifactId: ARTIFACT_ID,
    digests: [DIGEST],
    linkId: null,
    embedSessionId,
  });
});

test("a grant without an embed session keeps its meaning", () => {
  const linkId = randomUUID();
  const token = createPreviewAssetToken(SECRET, { artifactId: ARTIFACT_ID, digests: [DIGEST], linkId });
  const verified = verifyPreviewAssetToken(SECRET, token);
  assert.deepEqual(verified, {
    artifactId: ARTIFACT_ID,
    digests: [DIGEST],
    linkId,
    embedSessionId: null,
  });
  const payload = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  assert.equal("s" in payload, false, "a grant without an embed session writes no s field");
});

test("a tampered grant is refused", () => {
  const token = createPreviewAssetToken(SECRET, {
    artifactId: ARTIFACT_ID,
    digests: [DIGEST],
    embedSessionId: randomUUID(),
  });
  const [payload, signature] = token.split(".");
  assert.ok(payload !== undefined && signature !== undefined);
  assert.equal(verifyPreviewAssetToken(SECRET, token, Date.now() + 10 * 60_000), null, "an expired grant is refused");
  assert.equal(
    verifyPreviewAssetToken(
      SECRET,
      `${payload}.${signature.endsWith("A") ? `${signature.slice(0, -1)}B` : `${signature.slice(0, -1)}A`}`,
    ),
    null,
    "a changed signature is refused",
  );
  const changed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
  changed.s = randomUUID();
  const reencoded = Buffer.from(JSON.stringify(changed), "utf8").toString("base64url");
  assert.equal(verifyPreviewAssetToken(SECRET, `${reencoded}.${signature}`), null, "a changed payload is refused");
});

test("an invalid embed session id is refused on creation and verification", () => {
  for (const embedSessionId of ["", "not-a-uuid", "1234", randomUUID().replace("-", "x")]) {
    assert.equal(
      createPreviewAssetToken(SECRET, { artifactId: ARTIFACT_ID, digests: [DIGEST], embedSessionId }),
      "",
      `creation refuses ${embedSessionId}`,
    );
  }
  const base = {
    v: 1,
    a: ARTIFACT_ID,
    l: null,
    d: [DIGEST],
    e: Date.now() + 60_000,
  };
  for (const s of ["not-a-uuid", "", 42, null]) {
    assert.equal(
      verifyPreviewAssetToken(SECRET, signedPayload({ ...base, s })),
      null,
      `verification refuses s=${String(s)}`,
    );
  }
  const embedSessionId = randomUUID();
  const verified = verifyPreviewAssetToken(SECRET, signedPayload({ ...base, s: embedSessionId }));
  assert.deepEqual(verified, {
    artifactId: ARTIFACT_ID,
    digests: [DIGEST],
    linkId: null,
    embedSessionId,
  });
});
