#!/usr/bin/env node

import { createArtifactApi } from "../packages/plugin-core/src/api.ts";

const base = (process.env.ARTIFLOW_URL ?? "").replace(/\/+$/, "");
const token = process.env.ARTIFLOW_TOKEN ?? "";
const artifactId = process.env.ARTIFLOW_ARTIFACT ?? "";
const link = process.env.ARTIFLOW_LINK ?? "";
const document = process.env.ARTIFLOW_DOCUMENT ?? "";
const docV2 = process.env.ARTIFLOW_DOC_V2 ?? "";
const write = process.env.ARTIFLOW_SMOKE_WRITE === "1";

if (base === "" || token === "") {
  console.error("smoke-plugin-parity: set ARTIFLOW_URL and ARTIFLOW_TOKEN");
  process.exit(2);
}

const api = createArtifactApi({ base, token });
const failures = [];

async function step(name, run) {
  try {
    const value = await run();
    console.log(`ok    ${name}`, value === undefined ? "" : JSON.stringify(value).slice(0, 180));
  } catch (error) {
    const body = error && typeof error === "object" && "body" in error ? JSON.stringify(error.body) : String(error);
    failures.push({ name, body });
    console.error(`FAIL  ${name}: ${body}`);
  }
}

await step("artifact is readable", async () => {
  if (artifactId === "") throw new Error("ARTIFLOW_ARTIFACT is required");
  const detail = await api.metadata({ artifactId });
  return { kind: detail.kind, revisionId: detail.revisionId };
});

await step("design system reads tokens, css and components", async () => {
  const system = await api.sceneSystem({ artifactId });
  if (!Array.isArray(system.tokens) || typeof system.css !== "string") throw new Error("unexpected system payload");
  return { tokens: system.tokens.length, components: system.components.length, dangling: system.dangling.length };
});

await step("viewer link resolves to artifact, revision, page and artboard", async () => {
  const resolved = await api.resolveLink({ link: link === "" ? `/artifact/${artifactId}` : link });
  return {
    artifactId: resolved.artifactId,
    revisionId: resolved.revisionId,
    target: resolved.target,
    missing: resolved.missing,
  };
});

if (docV2 !== "") {
  await step("docs v2 read returns structured outline with version and digest", async () => {
    const outline = await api.docV2Read({ artifactId: docV2, mode: "outline", includeGuards: true });
    if (outline.formatVersion !== 2 || typeof outline.digest !== "string")
      throw new Error("unexpected docs v2 read payload");
    return { blockCount: outline.blockCount, seq: outline.seq, mode: outline.mode };
  });
  await step("docs v2 write persists through the authorized room transport and replays once", async () => {
    const outline = await api.docV2Read({ artifactId: docV2, mode: "outline" });
    const baseSeq = typeof outline.seq === "number" ? outline.seq : 0;
    const input = {
      artifactId: docV2,
      baseSeq,
      idempotencyKey: `smoke-doc-v2-${Date.now()}`,
      ops: [{ op: "set_attrs", node: { nodeId: "n_00000000000000000000000000000001" }, attrs: { level: 2 } }],
    };
    const written = await api.docV2Apply(input);
    if (written.replayed !== false || typeof written.documentDigest !== "string")
      throw new Error("unexpected docs v2 write payload");
    const tabs = Array.isArray(written.tabs) ? written.tabs : [];
    const mainTab = tabs.find((tab) => tab?.tabId === "main");
    const nextSeq = mainTab?.seq;
    const tabDigest = mainTab?.digest;
    if (typeof nextSeq !== "number" || nextSeq <= baseSeq || typeof tabDigest !== "string")
      throw new Error("docs v2 write did not advance the draft sequence");
    const reread = await api.docV2Read({ artifactId: docV2, mode: "outline" });
    if (reread.seq !== nextSeq || reread.digest !== tabDigest) throw new Error("docs v2 write was not persisted");
    const replayed = await api.docV2Apply(input);
    if (replayed.replayed !== true) throw new Error("docs v2 replay was not recognised");
    const afterReplay = await api.docV2Read({ artifactId: docV2, mode: "outline" });
    if (afterReplay.seq !== nextSeq || afterReplay.digest !== tabDigest)
      throw new Error("docs v2 replay changed the draft");
    return { baseSeq, seq: nextSeq, replayed: replayed.replayed, digest: written.documentDigest };
  });
}

if (write) {
  const quote = async () => {
    if (document === "") throw new Error("ARTIFLOW_DOCUMENT is required with ARTIFLOW_SMOKE_WRITE=1");
    const { lines } = await api.getMarkdown({ artifactId: document, from: 1, to: 1 });
    const first = lines[0] ?? "";
    if (first.length === 0) throw new Error("the first line of the document is empty, so it cannot be quoted");
    return {
      artifactId: document,
      anchor: {
        kind: "text-range",
        startLine: 1,
        startCol: 1,
        endLine: 1,
        endCol: first.length + 1,
        quotedText: first,
      },
    };
  };
  await step("comment root is created", async () => {
    const comment = await api.addComment({ ...(await quote()), body: "smoke: root comment" });
    if (typeof comment.id !== "string") throw new Error("no comment id");
    return { id: comment.id };
  });
  await step("comment replies, resolves and reopens", async () => {
    const first = await api.listComments({ artifactId: document });
    const root = first.comments.find((thread) => thread.body.startsWith("smoke:"));
    if (root === undefined) throw new Error("the smoke root was not listed");
    const reply = await api.replyComment({ artifactId: document, commentId: root.id, body: "smoke: reply" });
    const resolved = await api.setCommentResolved({ artifactId: document, commentId: root.id, resolved: true });
    const reopened = await api.setCommentResolved({ artifactId: document, commentId: root.id, resolved: false });
    return { reply: reply.id, resolved: resolved.id, reopened: reopened.id };
  });
}

if (failures.length > 0) {
  console.error(`smoke-plugin-parity: ${failures.length} step(s) failed`);
  process.exit(1);
}
console.log("smoke-plugin-parity: all steps passed");
