import assert from "node:assert/strict";
import test from "node:test";

import { sceneOp } from "@artiflow/contracts/scene-operations";
import {
  applyArtboardOps,
  artboardRemovedElementOf,
  artboardRestoreLocationAfter,
  artboardOpsFailureOf,
  type ArtboardOp,
} from "@artiflow/domain/artboard-ops";

const removeOf = (nodeId: string): ArtboardOp => ({ kind: "remove", nodeId });

const roundTrip = (source: string, nodeId: string) => {
  const removed = artboardRemovedElementOf(source, { kind: "remove", nodeId });
  assert.notEqual(removed, null, `location for ${nodeId}`);
  const removedWrite = applyArtboardOps(source, [removeOf(nodeId)]);
  assert.equal(removedWrite.rejection, null, JSON.stringify(removedWrite.rejection));
  const restored = applyArtboardOps(removedWrite.html, [{ kind: "restore", ...removed! }]);
  assert.equal(restored.rejection, null, JSON.stringify(restored.rejection));
  return { source, removed: removed!, removedWrite, restored };
};

test("removing and restoring every position gives back the byte-identical artboard", () => {
  const cases: readonly [string, string][] = [
    ["<div><section><p>first</p><span>second</span></section></div>", "0/0/0"],
    ["<div><section><p>first</p><span>second</span><i>third</i></section></div>", "0/0/1"],
    ["<div><section><p>first</p><span>second</span><i>third</i></section></div>", "0/0/2"],
    ["<div><section><em>only</em></section></div>", "0/0/0"],
    ["<div><section><div><p>nested</p></div></section></div>", "0/0/0/0"],
    ["<div><section>before <b>bold</b> after</section></div>", "0/0/0"],
    ["<div><section><!-- lead --><p>a</p> <!-- trailing --> tail</section></div>", "0/0/0"],
    ['<div><section><img src="/a.png" alt="a &amp; b"><br><hr></section></div>', "0/0/0"],
    ["<div><section><img src='/b.png' alt=\"x > y\"></section></div>", "0/0/0"],
    ['<div><section><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg></section></div>', "0/0/0"],
    ["<div><section><p>left &amp; right</p><span>x</span><!-- c --></section></div>", "0/0/0"],
  ];
  for (const [source, nodeId] of cases) {
    const result = roundTrip(source, nodeId);
    assert.equal(result.restored.html, source, `${nodeId}: ${source}`);
    assert.equal(result.removedWrite.applied, 1);
    assert.equal(result.restored.applied, 1);
  }
});

test("the stored location uses the gap before the next sibling and moves through later operations", () => {
  const source = "<div><section><article><p>A</p><em>B</em><span>C</span></article></section></div>";
  const location = artboardRemovedElementOf(source, { kind: "remove", nodeId: "0/0/0/1" });
  assert.deepEqual(location, { parentId: "0/0/0", index: 1, offset: 0, html: "<em>B</em>" });
  const removedHtml = applyArtboardOps(source, [removeOf("0/0/0/1")]).html;

  const inserted: ArtboardOp = { kind: "insert", anchorId: "0/0/0/0", position: "after", piece: "text" };
  const afterInsert = artboardRestoreLocationAfter(removedHtml, location!, inserted);
  assert.notEqual(afterInsert, null);
  assert.deepEqual([afterInsert!.parentId, afterInsert!.index], ["0/0/0", 2]);
  const insertedHtml = applyArtboardOps(removedHtml, [inserted]).html;
  const movedAfterInsert = artboardRestoreLocationAfter(insertedHtml, afterInsert!, {
    kind: "remove",
    nodeId: "0/0/0/0",
  });
  assert.notEqual(movedAfterInsert, null);
  assert.equal(movedAfterInsert!.index, 1);

  const duplicated = artboardRestoreLocationAfter(removedHtml, location!, {
    kind: "duplicate",
    nodeId: "0/0/0/0",
  });
  assert.deepEqual([duplicated!.parentId, duplicated!.index], ["0/0/0", 2]);

  const moved = artboardRestoreLocationAfter(removedHtml, location!, {
    kind: "move",
    nodeId: "0/0/0/0",
    parentId: "0/0/0",
    index: 1,
  });
  assert.notEqual(moved, null);
  assert.equal(moved!.index, 0);
  const movedHtml = applyArtboardOps(removedHtml, [
    { kind: "move", nodeId: "0/0/0/0", parentId: "0/0/0", index: 1 },
  ]).html;
  const restoredMoved = applyArtboardOps(movedHtml, [{ kind: "restore", ...moved! }]).html;
  assert.equal(restoredMoved, "<div><section><article><em>B</em><span>C</span><p>A</p></article></section></div>");

  const siblingRemoved = artboardRestoreLocationAfter(removedHtml, location!, removeOf("0/0/0/0"));
  assert.deepEqual([siblingRemoved!.parentId, siblingRemoved!.index], ["0/0/0", 0]);

  const other = artboardRemovedElementOf(removedHtml, { kind: "remove", nodeId: "0/0/0/0" });
  const afterRestore = artboardRestoreLocationAfter(removedHtml, location!, { kind: "restore", ...other! });
  assert.deepEqual([afterRestore!.parentId, afterRestore!.index], ["0/0/0", 2]);

  const parentRemoved = artboardRestoreLocationAfter(removedHtml, location!, {
    kind: "remove",
    nodeId: "0/0/0",
  });
  assert.equal(parentRemoved, null);
  assert.equal(artboardRestoreLocationAfter(removedHtml, location!, removeOf("0/0/0/0"))!.parentId, "0/0/0");
});

test("a shortened gap restores at its end and never splits an entity or comment", () => {
  const source = "<div><section>before <b>B</b> after &amp; more<!-- note --></section></div>";
  const location = artboardRemovedElementOf(source, { kind: "remove", nodeId: "0/0/0" });
  assert.notEqual(location, null);
  const removed = applyArtboardOps(source, [removeOf("0/0/0")]).html;
  const edited = removed.replace(" before", "").replace("more", "");
  const restored = applyArtboardOps(edited, [{ kind: "restore", ...location!, offset: 999 }]);
  assert.equal(restored.rejection, null);
  assert.ok(restored.html.includes("<b>B</b></section>"), "clamped to the end of the gap");

  const entity = "<div><section>&amp;<span>x</span></section></div>";
  const entityLocation = artboardRemovedElementOf("<div><section><b>B</b>&amp;<span>x</span></section></div>", {
    kind: "remove",
    nodeId: "0/0/0",
  });
  assert.notEqual(entityLocation, null);
  const entityRestored = applyArtboardOps(entity, [{ kind: "restore", ...entityLocation!, offset: 1 }]);
  assert.equal(entityRestored.rejection, null);
  assert.ok(entityRestored.html.includes("&amp;<b>B</b>"), "does not split the entity");

  const comment = "<div><section><!-- comment --><span>x</span></section></div>";
  const commentLocation = artboardRemovedElementOf(
    "<div><section><!-- comment --><b>B</b><span>x</span></section></div>",
    {
      kind: "remove",
      nodeId: "0/0/0",
    },
  );
  assert.notEqual(commentLocation, null);
  const commentRestored = applyArtboardOps(comment, [{ kind: "restore", ...commentLocation!, offset: 2 }]);
  assert.equal(commentRestored.rejection, null);
  assert.ok(commentRestored.html.includes("--><b>B</b>"), "does not split a comment");
});

test("restore refuses a missing parent, an out-of-range index, guarded parents and non-element markup", () => {
  const source = "<div><section><select><option>one</option></select></section></div>";
  assert.equal(
    applyArtboardOps(source, [{ kind: "restore", parentId: "0/0/0", index: 0, offset: 0, html: "<b>x</b>" }]).rejection
      ?.reason,
    "guarded",
  );
  assert.equal(
    applyArtboardOps("<div><section><p>a</p></section></div>", [
      { kind: "restore", parentId: "0/0/9", index: 0, offset: 0, html: "<b>x</b>" },
    ]).rejection?.reason,
    "missing-node",
  );
  assert.equal(
    applyArtboardOps("<div><section><p>a</p></section></div>", [
      { kind: "restore", parentId: "0/0", index: 5, offset: 0, html: "<b>x</b>" },
    ]).rejection?.reason,
    "invalid-index",
  );
  for (const html of ["text", "<b>x</b><i>y</i>", "<b>x", "<b>x</b> tail", "<!-- c -->", ""]) {
    const write = applyArtboardOps("<div><section><p>a</p></section></div>", [
      { kind: "restore", parentId: "0/0", index: 0, offset: 0, html },
    ]);
    assert.notEqual(write.rejection, null, html);
  }
  assert.equal(
    applyArtboardOps(
      "<div><section><p>" + "x".repeat(40) + "</p></section></div>",
      [{ kind: "restore", parentId: "0/0", index: 0, offset: 0, html: "<b>big</b>" }],
      { maxBytes: 10 },
    ).rejection?.reason,
    "too-large",
  );
  assert.equal(
    artboardOpsFailureOf([
      { kind: "restore", parentId: "0", index: 0, offset: 0, html: "<b>x</b>" },
      { kind: "remove", nodeId: "0/0" },
    ])?.reason,
    "structural-order",
  );
});

test("agents cannot send restore through the scene operation schema", () => {
  const parsed = sceneOp.safeParse({
    op: "edit_artboard",
    frameId: "f1",
    htmlDigest: "0".repeat(64),
    ops: [{ kind: "restore", parentId: "0", index: 0, offset: 0, html: "<b>x</b>" }],
  });
  assert.equal(parsed.success, false);
});
