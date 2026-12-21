#!/usr/bin/env node

import { createArtifactApi } from "../packages/plugin-core/src/api.ts";

const base = (process.env.ARTIFLOW_URL ?? "").replace(/\/+$/, "");
const token = process.env.ARTIFLOW_TOKEN ?? "";
const artifactId = process.env.ARTIFLOW_ARTIFACT ?? "";
const link = process.env.ARTIFLOW_LINK ?? "";
const doc = process.env.ARTIFLOW_DOC ?? "";
const document = process.env.ARTIFLOW_DOCUMENT ?? doc;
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

if (doc !== "") {
  await step("docs read returns structured outline with version and digest", async () => {
    const outline = await api.docRead({ artifactId: doc, mode: "outline", includeGuards: true });
    if (outline.formatVersion !== 2 || typeof outline.digest !== "string")
      throw new Error("unexpected docs read payload");
    return { blockCount: outline.blockCount, seq: outline.seq, mode: outline.mode };
  });
  await step("docs write persists through the authorized room transport and replays once", async () => {
    const outline = await api.docRead({ artifactId: doc, mode: "outline" });
    const baseSeq = typeof outline.seq === "number" ? outline.seq : 0;
    const blocks = Array.isArray(outline.blocks) ? outline.blocks : [];
    const target =
      blocks.find((entry) => typeof entry?.nodeId === "string" && entry.type === "heading") ??
      blocks.find((entry) => typeof entry?.nodeId === "string");
    if (!target) throw new Error("the smoke document has no heading or block to edit");
    const input = {
      artifactId: doc,
      baseSeq,
      idempotencyKey: `smoke-doc-${Date.now()}`,
      ops: [
        {
          op: "set_attrs",
          node: { nodeId: target.nodeId },
          attrs: target.type === "heading" ? { level: 2 } : { textAlign: "center" },
        },
      ],
    };
    const written = await api.docApply(input);
    if (written.replayed !== false || typeof written.documentDigest !== "string")
      throw new Error("unexpected docs write payload");
    const tabs = Array.isArray(written.tabs) ? written.tabs : [];
    const mainTab = tabs.find((tab) => tab?.tabId === "main");
    const nextSeq = mainTab?.seq;
    const tabDigest = mainTab?.digest;
    if (typeof nextSeq !== "number" || nextSeq <= baseSeq || typeof tabDigest !== "string")
      throw new Error("docs write did not advance the draft sequence");
    const reread = await api.docRead({ artifactId: doc, mode: "outline" });
    if (reread.seq !== nextSeq || reread.digest !== tabDigest) throw new Error("docs write was not persisted");
    const replayed = await api.docApply(input);
    if (replayed.replayed !== true) throw new Error("docs replay was not recognised");
    const afterReplay = await api.docRead({ artifactId: doc, mode: "outline" });
    if (afterReplay.seq !== nextSeq || afterReplay.digest !== tabDigest)
      throw new Error("docs replay changed the draft");
    return { baseSeq, seq: nextSeq, replayed: replayed.replayed, digest: written.documentDigest };
  });
}

if (write) {
  const quote = async () => {
    if (document === "") throw new Error("ARTIFLOW_DOCUMENT is required with ARTIFLOW_SMOKE_WRITE=1");
    const outline = await api.docRead({ artifactId: document, mode: "outline" });
    const blocks = Array.isArray(outline.blocks) ? outline.blocks : [];
    const first = blocks.find(
      (block) =>
        typeof block?.nodeId === "string" && typeof block?.textPreview === "string" && block.textPreview.length > 0,
    );
    if (!first) throw new Error("the document has no block with text to quote");
    return {
      artifactId: document,
      anchor: {
        kind: "doc",
        tabId: "main",
        nodeId: first.nodeId,
        targetKind: "block",
        quotedText: first.textPreview,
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
