import assert from "node:assert/strict";
import { test } from "node:test";

import {
  caretOutsideMention,
  commentTextParts,
  editCommentText,
  insertCommentMention,
  readCommentText,
  writeCommentText,
} from "@artiflow/domain/comment-mention-text";
import { mentionIdsOfCommentBody } from "@artiflow/domain/doc-comments";

const stored = "@[Nora Ellis](mention:u-nora) can you ask @[Theo](mention:u-theo)?";

test("a stored comment is read as names and written back unchanged", () => {
  const value = readCommentText(stored);
  assert.equal(value.text, "@Nora Ellis can you ask @Theo?");
  assert.equal(writeCommentText(value), stored);
  assert.deepEqual(commentTextParts(value), [
    { kind: "mention", text: "@Nora Ellis", id: "u-nora" },
    { kind: "text", text: " can you ask " },
    { kind: "mention", text: "@Theo", id: "u-theo" },
    { kind: "text", text: "?" },
  ]);
  assert.deepEqual(readCommentText("plain @text"), { text: "plain @text", mentions: [] });
});

test("deleting one letter of a mention removes all of it and the person is not notified", () => {
  const value = readCommentText(stored);
  const edited = editCommentText(value, "@Nora Elli can you ask @Theo?", 10);
  assert.equal(edited.value.text, " can you ask @Theo?");
  assert.equal(edited.caret, 0);
  assert.deepEqual(mentionIdsOfCommentBody(writeCommentText(edited.value)), ["u-theo"]);
});

test("typing around a mention keeps it, and typing inside turns it into text", () => {
  const value = readCommentText("Hi @[Nora](mention:u-nora)");
  const after = editCommentText(value, "Hi @Nora!", 9);
  assert.equal(writeCommentText(after.value), "Hi @[Nora](mention:u-nora)!");
  const before = editCommentText(value, "Oh Hi @Nora", 3);
  assert.equal(writeCommentText(before.value), "Oh Hi @[Nora](mention:u-nora)");
  const inside = editCommentText(value, "Hi @NoXra", 7);
  assert.equal(writeCommentText(inside.value), "Hi @NoXra");
});

test("replacing a selection across a mention removes the whole mention", () => {
  const value = readCommentText(stored);
  const edited = editCommentText(value, "@Nora Z can you ask @Theo?", 7);
  assert.equal(edited.value.text, "Z can you ask @Theo?");
  assert.equal(edited.caret, 1);
  const undone = editCommentText(value, "@No", 3, { wholeMentions: false });
  assert.deepEqual(undone.value, { text: "@No", mentions: [] });
});

test("repeated mentions stay separate, and a pasted code becomes a name", () => {
  const twice = readCommentText("@[Nora](mention:u-nora) @[Nora](mention:u-nora)");
  const one = editCommentText(twice, "@Nora @Nor", 10);
  assert.equal(writeCommentText(one.value), "@[Nora](mention:u-nora) ");
  const pasted = editCommentText({ text: "Ask ", mentions: [] }, "Ask @[Theo](mention:u-theo)", 27);
  assert.equal(pasted.value.text, "Ask @Theo");
  assert.equal(pasted.caret, 9);
  assert.equal(writeCommentText(pasted.value), "Ask @[Theo](mention:u-theo)");
});

test("choosing a person replaces only the typed letters and leaves the caret after the name", () => {
  const value = readCommentText("Ask @no about it");
  const edit = insertCommentMention(value, { from: 4, to: 7 }, { id: "u-nora", name: "Nora Ellis" });
  assert.equal(edit.value.text, "Ask @Nora Ellis about it");
  assert.equal(edit.caret, 16);
  assert.equal(writeCommentText(edit.value), "Ask @[Nora Ellis](mention:u-nora) about it");
  const atEnd = insertCommentMention(readCommentText("Hello"), { from: 5, to: 5 }, { id: "u-theo", name: "Theo" });
  assert.equal(atEnd.value.text, "Hello @Theo ");
  assert.equal(atEnd.caret, 12);
});

test("names with brackets or line breaks survive the round trip as they are shown", () => {
  const edit = insertCommentMention(
    { text: "", mentions: [] },
    { from: 0, to: 0 },
    { id: "u-1", name: "Ana [QA]\nTeam" },
  );
  assert.equal(edit.value.text, "@Ana [QATeam ");
  const body = writeCommentText(edit.value);
  assert.deepEqual(readCommentText(body), edit.value);
  assert.deepEqual(mentionIdsOfCommentBody(body), ["u-1"]);
  const empty = insertCommentMention({ text: "", mentions: [] }, { from: 0, to: 0 }, { id: "u-2", name: "]" });
  assert.equal(empty.value.text, "@u-2 ");
});

test("the caret never rests inside a mention", () => {
  const value = readCommentText("Hi @[Nora](mention:u-nora)!");
  assert.equal(caretOutsideMention(value, 4, 3), 8);
  assert.equal(caretOutsideMention(value, 7, 8), 3);
  assert.equal(caretOutsideMention(value, 2, 0), 2);
  assert.equal(caretOutsideMention(value, 4, 5), 3);
});
