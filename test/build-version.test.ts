import assert from "node:assert/strict";
import test from "node:test";

import { buildRevisionTitle, buildVersionLabel } from "../apps/dashboard/src/lib/use-build-version.ts";

test("a build label names the product, the version and the short revision", () => {
  assert.equal(buildVersionLabel({ version: "0.4.1", revision: "abc1234def5678" }), "Artiflow 0.4.1 · abc1234");
  assert.equal(buildVersionLabel({ version: "0.4.1", revision: "abc" }), "Artiflow 0.4.1 · abc");
  assert.equal(buildVersionLabel({ version: " 0.4.1 ", revision: " abc1234 " }), "Artiflow 0.4.1 · abc1234");
});

test("the revision is omitted when the build carries none, and development builds stay as-is", () => {
  assert.equal(buildVersionLabel({ version: "0.4.1", revision: "unknown" }), "Artiflow 0.4.1");
  assert.equal(buildVersionLabel({ version: "dev", revision: "unknown" }), "Artiflow dev");
});

test("the title keeps the full revision and stays empty without one", () => {
  assert.equal(buildRevisionTitle({ version: "0.4.1", revision: "abc1234def5678" }), "abc1234def5678");
  assert.equal(buildRevisionTitle({ version: "0.4.1", revision: "unknown" }), undefined);
});
