import assert from "node:assert/strict";
import { test, afterEach } from "node:test";

import { SCENE_FORMAT_VERSION } from "@artiflow/domain/scene";

import { getPublishedScene, parsePublishedScene } from "../apps/dashboard/src/canvas/scene-api.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; init: RequestInit };
const useFetch = (reply: (call: Call) => Response): Call[] => {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const call: Call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return reply(call);
  }) as typeof fetch;
  return calls;
};
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const scene = () => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "frame-1",
      page: "page-1",
      name: "Home",
      x: 0,
      y: 0,
      w: 800,
      h: 600,
      nodes: [{ id: "rect-1", type: "rect", x: 40, y: 40, w: 200, h: 120, fill: "#e5e7eb" }],
    },
  ],
});

const body = (patch: Record<string, unknown> = {}) => ({
  kind: "canvas",
  artifactId: "a1",
  revisionId: "rev-9",
  revisionNumber: 9,
  access: "view",
  scene: scene(),
  ...patch,
});

test("a published answer keeps its access, revision and inline scene", () => {
  assert.deepEqual(parsePublishedScene(body()), {
    artifactId: "a1",
    revisionId: "rev-9",
    revisionNumber: 9,
    access: "view",
    scene: scene(),
  });
  for (const access of ["edit", "comment", "view"]) {
    assert.equal(parsePublishedScene(body({ access }))?.access, access, `${access} is a known access`);
  }
});

test("a published answer that is not exactly the contract is unreadable", () => {
  const rejected: Array<[string, unknown]> = [
    ["no kind", body({ kind: "document" })],
    ["no artifact", body({ artifactId: "" })],
    ["no revision", body({ revisionId: "" })],
    ["revision zero", body({ revisionNumber: 0 })],
    ["fractional revision", body({ revisionNumber: 2.5 })],
    ["unknown access", body({ access: "owner" })],
    ["no scene", body({ scene: null })],
    ["broken scene", body({ scene: { ...scene(), frames: [{ id: "f" }] } })],
    ["not an object", "nope"],
  ];
  for (const [what, value] of rejected) {
    assert.equal(parsePublishedScene(value), null, what);
  }
});

test("the published read asks the endpoint for that artifact and nothing else", async () => {
  const calls = useFetch(() => json(body({ access: "comment" })));
  const answer = await getPublishedScene("a1");
  assert.equal(answer.ok, true);
  assert.equal(answer.ok ? answer.value.access : null, "comment");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "/api/artifacts/a1/published");
  assert.equal(calls[0]?.init.method, "GET");
  assert.equal(calls[0]?.init.credentials, "same-origin");
  assert.equal(calls[0]?.init.body, undefined, "the read sends no body");
});

test("the published read encodes the id in its path", async () => {
  const calls = useFetch(() => json(body()));
  await getPublishedScene("a b/c");
  assert.equal(calls[0]?.url, "/api/artifacts/a%20b%2Fc/published");
});

test("an unreadable published body is a failure, never a half scene", async () => {
  useFetch(() => json({ kind: "canvas", artifactId: "a1" }));
  const answer = await getPublishedScene("a1");
  assert.equal(answer.ok, false);
  assert.equal(answer.ok ? "" : answer.code, "unreadable_answer");
});

test("http statuses keep the code the page decides its mode from", async () => {
  const cases: Array<[number, unknown, string]> = [
    [401, null, "unauthorized"],
    [404, { error: "not_found" }, "not_found"],
    [409, { error: "wrong_kind" }, "wrong_kind"],
    [409, { error: "no_current_revision" }, "no_current_revision"],
    [500, { error: "artifact_unavailable" }, "artifact_unavailable"],
    [500, null, "http_500"],
  ];
  for (const [status, payload, code] of cases) {
    useFetch(() => json(payload, status));
    const answer = await getPublishedScene("a1");
    assert.equal(answer.ok, false, `${status} fails`);
    assert.equal(answer.ok ? "" : answer.code, code, `${status} keeps ${code}`);
  }
});

test("a network failure is its own code, not a server rejection", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  const answer = await getPublishedScene("a1");
  assert.equal(answer.ok, false);
  assert.equal(answer.ok ? "" : answer.code, "network");
});
