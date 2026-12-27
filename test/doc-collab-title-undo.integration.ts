import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { chromium, type BrowserContext, type Page } from "playwright-core";

import { publicResource } from "../apps/api/src/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserElement,
  callMcp,
  draftBlockTextOf,
  draftState,
  earnToken,
  heading,
  nodeIdOf,
  okState,
  openEditor,
  openLibrarySession,
  paragraph,
  placeCaretAtEnd,
  rawState,
  readHeaderTitle,
  reservationBadgeCenter,
  seedArtifact,
  SKIP_BROWSER,
  startHarness,
  waitDraftBlockText,
  waitHeaderTitle,
  waitHeadingText,
  waitLiveReservationState,
  waitParagraphs,
  waitReservationPendingBadge,
  waitSaved,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

const waitStoredTitleValue = async (read: () => Promise<string>, expected: string, timeout = 8_000): Promise<void> => {
  const deadline = Date.now() + timeout;
  let current = await read();
  while (current !== expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    current = await read();
  }
  assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
};

type EditorContent = BrowserElement & {
  editor: { state: { selection: { from: number; to: number } } };
};

test(
  "C1 linked H1 keeps title link across empty rewrite, reload, undo, MCP writes and shared permissions",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "H1 Link Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "H1 Link Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "H1 Link Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const created = await fetch(`${apiUrl}/api/artifacts/new`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
        body: JSON.stringify({ kind: "doc" }),
      });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()) as { artifactId: string; title: string };
      const artifactId = createdBody.artifactId;
      assert.equal(createdBody.title, "Untitled document");
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
        [artifactId, editorAccount.userId, ownerAccount.userId],
      );
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const createdDraft = await draftState(database, artifactId);
      const createdHeading = createdDraft.state.doc.content[0] as { attrs: { nodeId: string; titleLink?: boolean } };
      assert.equal(createdHeading.attrs.titleLink, true, "new documents carry an explicit title link identity");
      const titleId = createdHeading.attrs.nodeId;
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const titleWrites: { page: string; body: string }[] = [];
      const watchTitleWrites = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titleWrites.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;
      const clearHeading = async (page: Page): Promise<void> => {
        const locator = page.locator(`.doc-editor-content [data-node-id="${titleId}"]`);
        await locator.click();
        await page.waitForFunction(
          () => document.activeElement === document.querySelector(".doc-editor-content"),
          null,
          { timeout: 5_000 },
        );
        const deadline = Date.now() + 5_000;
        while (true) {
          await page.keyboard.press("End");
          await page.keyboard.press("Shift+Home");
          const selected = await page
            .waitForFunction(
              () => {
                const content = document.querySelector(".doc-editor-content") as EditorContent | null;
                const heading = content?.querySelectorAll("h1")[0]?.textContent ?? "";
                const selection = content?.editor.state.selection;
                return heading !== "" && selection !== undefined && selection.to - selection.from === heading.length;
              },
              null,
              { timeout: 500 },
            )
            .then(
              () => true,
              () => false,
            );
          if (selected) break;
          assert.ok(Date.now() < deadline, "the editor selects the whole linked H1");
        }
        await page.keyboard.press("Backspace");
      };
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      watchTitleWrites(owner.page, "owner");
      watchTitleWrites(editor.page, "editor");
      watchTitleWrites(reader.page, "reader");
      try {
        assert.equal(await editor.page.getByLabel("Document title").isEditable(), false);
        assert.equal(await reader.page.getByLabel("Document title").count(), 0);
        await owner.page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Document title",
          null,
          { timeout: 5_000 },
        );
        await clearHeading(owner.page);
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Untitled document", "emptying a linked H1 never persists an empty title");
        assert.equal(await readHeaderTitle(owner.page), "Untitled document");
        assert.equal(writesOf("owner"), 0, "emptying the linked H1 sends no metadata write");

        await owner.page.keyboard.insertText("Nuevo nombre");
        await waitHeadingText(owner.page, titleId, "Nuevo nombre");
        await waitHeaderTitle(owner.page, "Nuevo nombre");
        await waitStoredTitleValue(storedTitle, "Nuevo nombre");
        await waitSaved(owner.page, 20_000);
        assert.equal(
          writesOf("owner"),
          1,
          `rewriting the emptied linked H1 renames once: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.getByRole("button", { name: "Undo", exact: true }).click();
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.keyboard.insertText("Nombre tras undo");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo");
        await waitHeaderTitle(owner.page, "Nombre tras undo");
        await waitStoredTitleValue(storedTitle, "Nombre tras undo");
        await waitSaved(owner.page, 20_000);
        assert.equal(
          writesOf("owner"),
          2,
          `undo keeps the link and the rewrite renames once: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Nombre tras undo!");
        await waitHeaderTitle(owner.page, "Nombre tras undo!");
        await waitStoredTitleValue(storedTitle, "Nombre tras undo!");
        await waitSaved(owner.page, 20_000);
        assert.equal(writesOf("owner"), 3, `reload keeps the linked H1: ${JSON.stringify(titleWrites)}`);

        await clearHeading(owner.page);
        await waitHeadingText(owner.page, titleId, "");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Nombre tras undo!", "emptying again never persists an empty title");
        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.insertText("Nombre final");
        await waitHeadingText(owner.page, titleId, "Nombre final");
        await waitHeaderTitle(owner.page, "Nombre final");
        await waitStoredTitleValue(storedTitle, "Nombre final");
        await waitSaved(owner.page, 20_000);
        assert.equal(writesOf("owner"), 4, `empty across reload keeps the link: ${JSON.stringify(titleWrites)}`);

        const mcpToken = await earnToken({
          baseUrl: apiUrl,
          origin: uiUrl,
          cookie: ownerCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicResource({ publicOrigin: uiUrl }),
        });
        const beforeMcp = await draftState(database, artifactId);
        const headingBefore = beforeMcp.state.doc.content[0] as { attrs: { nodeId: string }; content?: unknown[] };
        const textBefore = "Nombre final";
        const mcpEdit = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: beforeMcp.seq,
          idempotencyKey: `h1-link-mcp-edit-${randomUUID()}`,
          ops: [
            {
              op: "replace_range",
              target: { nodeId: headingBefore.attrs.nodeId },
              start: 0,
              end: textBefore.length,
              content: [{ type: "text", text: "MCP cambio" }],
            },
          ],
        });
        assert.equal(mcpEdit.replayed, false);
        await waitHeadingText(owner.page, titleId, "MCP cambio", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio", 20_000);
        await waitHeadingText(reader.page, titleId, "MCP cambio", 20_000);
        await owner.page.waitForTimeout(1_000);
        assert.equal(await storedTitle(), "Nombre final", "remote MCP H1 edit does not rename the artifact");
        assert.equal(writesOf("owner"), 4, "remote MCP H1 edit sends no browser metadata write");
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        const mcpRename = await callMcp(apiUrl, mcpToken, "artifact_update_metadata", {
          artifactId,
          title: "Titulo por MCP",
        });
        assert.equal(mcpRename.title, "Titulo por MCP");
        await waitHeaderTitle(owner.page, "Titulo por MCP", 20_000);
        await waitHeaderTitle(editor.page, "Titulo por MCP", 20_000);
        await waitHeaderTitle(reader.page, "Titulo por MCP", 20_000);
        await waitStoredTitleValue(storedTitle, "Titulo por MCP");
        await waitHeadingText(owner.page, titleId, "MCP cambio");
        await owner.page.waitForTimeout(1_000);
        assert.equal(writesOf("owner"), 4, "MCP metadata rename triggers no browser metadata write");
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        await placeCaretAtEnd(editor.page, titleId);
        await editor.page.keyboard.type(" editado");
        await waitHeadingText(owner.page, titleId, "MCP cambio editado", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio editado", 20_000);
        await waitSaved(owner.page, 20_000);
        await waitSaved(editor.page, 20_000);
        assert.equal(await storedTitle(), "Titulo por MCP", "collaborator linked H1 edit never renames");
        assert.equal(writesOf("owner"), 4, "collaborator H1 edit sends no owner metadata write");
        assert.equal(writesOf("editor"), 0);
        const afterEditorEdit = await draftState(database, artifactId);
        const unlinkedHeading = afterEditorEdit.state.doc.content[0] as {
          attrs: { titleLink?: boolean; nodeId: string };
        };
        assert.equal(unlinkedHeading.attrs.nodeId, titleId, "collaborator edit keeps the heading identity");
        assert.equal(unlinkedHeading.attrs.titleLink, undefined, "collaborator edit clears the explicit title link");

        await owner.page.getByLabel("Document title").fill("Nombre desde owner");
        await owner.page.keyboard.press("Enter");
        await waitHeaderTitle(owner.page, "Nombre desde owner");
        await waitHeaderTitle(editor.page, "Nombre desde owner", 20_000);
        await waitHeaderTitle(reader.page, "Nombre desde owner", 20_000);
        await waitStoredTitleValue(storedTitle, "Nombre desde owner");
        await waitHeadingText(owner.page, titleId, "MCP cambio editado");
        await owner.page.waitForFunction(
          () => (document.querySelector(".doc-notice")?.textContent ?? "").includes("independent"),
          null,
          { timeout: 5_000 },
        );
        assert.equal(writesOf("owner"), 5, `owner header rename writes once: ${JSON.stringify(titleWrites)}`);
        assert.equal(writesOf("editor"), 0);
        assert.equal(writesOf("reader"), 0);

        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await editor.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await editor.page.waitForSelector(".doc-editor-content");
        await waitHeaderTitle(owner.page, "Nombre desde owner", 20_000);
        await waitHeaderTitle(editor.page, "Nombre desde owner", 20_000);
        await waitHeadingText(owner.page, titleId, "MCP cambio editado", 20_000);
        await waitHeadingText(editor.page, titleId, "MCP cambio editado", 20_000);
        await clearHeading(editor.page);
        await editor.page.keyboard.type("Nombre desde owner");
        await waitHeadingText(owner.page, titleId, "Nombre desde owner", 20_000);
        await waitHeadingText(editor.page, titleId, "Nombre desde owner", 20_000);
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Nombre desde owner!");
        await waitHeadingText(editor.page, titleId, "Nombre desde owner!");
        await owner.page.waitForTimeout(1_000);
        assert.equal(
          await storedTitle(),
          "Nombre desde owner",
          "an unlinked H1 never relinks after a remote edit that matches the title",
        );
        assert.equal(writesOf("owner"), 5, "unlinked H1 edit sends no metadata write");
        assert.equal(writesOf("editor"), 0);
      } finally {
        await owner.context.close();
        await editor.context.close();
        await reader.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1c undo and redo keep a settled linked rename in step across two sessions and reload without touching independent headings or other changes",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1c] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1c Rename Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1c Rename Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const storedTitleOf = async (artifactId: string): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };

      const linkedTitleId = nodeIdOf(1301);
      const linkedParagraphA = nodeIdOf(1302);
      const linkedParagraphB = nodeIdOf(1303);
      const linkedState = okState(
        rawState([
          heading(linkedTitleId, "Titulo A", 1, { titleLink: true }),
          paragraph(linkedParagraphA, "Cuerpo uno"),
          paragraph(linkedParagraphB, "Cuerpo dos"),
        ]),
      );
      const linkedId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: linkedState,
        title: "Titulo A",
      });
      const ownerWrites: string[] = [];
      const editorWrites: string[] = [];
      const watchWrites = (page: Page, sink: string[]): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${linkedId}/metadata`)) {
            sink.push(request.postData() ?? "");
          }
        });
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: editorCookie });
      watchWrites(oa.page, ownerWrites);
      watchWrites(ob.page, editorWrites);
      try {
        await placeCaretAtEnd(ob.page, linkedParagraphB);
        await ob.page.keyboard.type(" editado por B");
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);

        await oa.page.getByLabel("Document title").fill("Titulo B");
        await oa.page.keyboard.press("Enter");
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo B");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await oa.page.waitForTimeout(900);
        assert.equal(ownerWrites.length, 1, `one settled rename write: ${JSON.stringify(ownerWrites)}`);
        assert.equal(editorWrites.length, 0, "the remote session never writes the title");

        await oa.page.keyboard.press(undoKey);
        await waitHeadingText(oa.page, linkedTitleId, "Titulo A");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo A");
        await waitHeaderTitle(oa.page, "Titulo A");
        await waitHeaderTitle(ob.page, "Titulo A");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo A");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        await oa.page.keyboard.press(redoKey);
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo B");
        await waitSaved(oa.page, 20_000);
        await waitSaved(ob.page, 20_000);
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        await oa.page.reload({ waitUntil: "domcontentloaded" });
        await ob.page.reload({ waitUntil: "domcontentloaded" });
        await oa.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await ob.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await oa.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await waitHeadingText(oa.page, linkedTitleId, "Titulo B");
        await waitHeadingText(ob.page, linkedTitleId, "Titulo B");
        await waitHeaderTitle(oa.page, "Titulo B");
        await waitHeaderTitle(ob.page, "Titulo B");
        await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);

        const secondOwner = await openEditor({ browser, origin: uiUrl, artifactId: linkedId, cookie: ownerCookie });
        try {
          await oa.page.getByLabel("Document title").fill("Titulo C");
          await oa.page.keyboard.press("Enter");
          await waitHeadingText(oa.page, linkedTitleId, "Titulo C");
          await waitHeadingText(ob.page, linkedTitleId, "Titulo C");
          await waitHeadingText(secondOwner.page, linkedTitleId, "Titulo C");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo C");
          await waitSaved(oa.page, 20_000);

          await secondOwner.page.getByLabel("Document title").fill("Titulo D");
          await secondOwner.page.keyboard.press("Enter");
          await waitHeadingText(secondOwner.page, linkedTitleId, "Titulo D");
          await waitHeadingText(oa.page, linkedTitleId, "Titulo D");
          await waitHeadingText(ob.page, linkedTitleId, "Titulo D");
          await waitHeaderTitle(oa.page, "Titulo D");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo D");
          await waitSaved(oa.page, 20_000);
          await waitSaved(secondOwner.page, 20_000);
          const writesBeforeUndo = ownerWrites.length;

          await oa.page.keyboard.press(undoKey);
          await oa.page.waitForTimeout(900);
          assert.equal(
            await oa.page.locator(`.doc-editor-content [data-node-id="${linkedTitleId}"]`).textContent(),
            "Titulo D",
            "undo does not roll back another session's concurrent rename",
          );
          await waitHeaderTitle(oa.page, "Titulo D");
          await waitHeaderTitle(secondOwner.page, "Titulo D");
          await waitStoredTitleValue(() => storedTitleOf(linkedId), "Titulo D");
          assert.equal(
            ownerWrites.length,
            writesBeforeUndo,
            `the skipped undo does not write metadata: ${JSON.stringify(ownerWrites)}`,
          );
          await waitParagraphs(oa.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
          await waitParagraphs(ob.page, ["Cuerpo uno", "Cuerpo dos editado por B"], 20_000);
        } finally {
          await secondOwner.context.close();
        }
      } finally {
        await oa.context.close();
        await ob.context.close();
      }

      const h1TitleId = nodeIdOf(1311);
      const h1BodyId = nodeIdOf(1312);
      const h1State = okState(
        rawState([heading(h1TitleId, "H1 A", 1, { titleLink: true }), paragraph(h1BodyId, "Cuerpo H1")]),
      );
      const h1Id = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: h1State,
        title: "H1 A",
      });
      const h1Owner = await openEditor({ browser, origin: uiUrl, artifactId: h1Id, cookie: ownerCookie });
      const h1Editor = await openEditor({ browser, origin: uiUrl, artifactId: h1Id, cookie: editorCookie });
      try {
        await h1Owner.page.locator(`.doc-editor-content [data-node-id="${h1TitleId}"]`).click();
        await h1Owner.page.keyboard.press("End");
        await h1Owner.page.keyboard.type(" B");
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
        await waitHeaderTitle(h1Editor.page, "H1 A B");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A B");
        await waitSaved(h1Owner.page, 20_000);
        await h1Owner.page.waitForTimeout(900);

        await h1Owner.page.keyboard.press(undoKey);
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A");
        await waitHeaderTitle(h1Owner.page, "H1 A");
        await waitHeaderTitle(h1Editor.page, "H1 A");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A");
        await waitSaved(h1Owner.page, 20_000);

        await h1Owner.page.keyboard.press(redoKey);
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeadingText(h1Editor.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
        await waitHeaderTitle(h1Editor.page, "H1 A B");
        await waitStoredTitleValue(() => storedTitleOf(h1Id), "H1 A B");
        await h1Owner.page.reload({ waitUntil: "domcontentloaded" });
        await h1Owner.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitHeadingText(h1Owner.page, h1TitleId, "H1 A B");
        await waitHeaderTitle(h1Owner.page, "H1 A B");
      } finally {
        await h1Owner.context.close();
        await h1Editor.context.close();
      }

      const independentTitleId = nodeIdOf(1321);
      const independentBodyId = nodeIdOf(1322);
      const independentState = okState(
        rawState([
          heading(independentTitleId, "Independiente", 1),
          paragraph(independentBodyId, "Cuerpo independiente"),
        ]),
      );
      const independentId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        state: independentState,
        title: "Nombre propio",
      });
      const independent = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: independentId,
        cookie: ownerCookie,
      });
      try {
        await independent.page.getByLabel("Document title").fill("Nombre nuevo");
        await independent.page.keyboard.press("Enter");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await independent.page.keyboard.press(undoKey);
        await independent.page.waitForTimeout(300);
        assert.equal(
          await independent.page.locator(`.doc-editor-content [data-node-id="${independentTitleId}"]`).textContent(),
          "Independiente",
          "undo never rewrites an independent heading",
        );
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await independent.page.locator(`.doc-editor-content [data-node-id="${independentTitleId}"]`).click();
        await independent.page.keyboard.press("End");
        await independent.page.keyboard.type(" propio");
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await independent.page.waitForTimeout(900);
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await independent.page.keyboard.press(undoKey);
        await waitHeadingText(independent.page, independentTitleId, "Independiente");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await independent.page.keyboard.press(redoKey);
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
        await waitStoredTitleValue(() => storedTitleOf(independentId), "Nombre nuevo");
        await independent.page.reload({ waitUntil: "domcontentloaded" });
        await independent.page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await waitHeadingText(independent.page, independentTitleId, "Independiente propio");
        await waitHeaderTitle(independent.page, "Nombre nuevo");
      } finally {
        await independent.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1e combined rename and reservation undo keeps remote MCP delivery, immediate post-close delivery and library reopen permission checks",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1e] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1e Combined Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1e Combined Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "C1e Combined Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Propuesta inicial",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `combined-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string; guard?: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      const cierre = reservations[2];
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor'), ($1, $4, $3, 'reader')`,
        [artifactId, editorAccount.userId, ownerAccount.userId, readerAccount.userId],
      );
      const storedTitleOf = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const owner = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        blockGenerationStream: true,
      });
      const page = owner.page;
      const generationRequests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes(`/api/artifacts/${artifactId}/generation`)) generationRequests.push(request.url());
      });
      try {
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        const titleInput = page.locator('input[aria-label="Document title"]');
        const resumenCenter = await reservationBadgeCenter(page, resumen.id);
        await page.mouse.click(resumenCenter.x, resumenCenter.y);
        await page.keyboard.type("Edicion humana");
        await waitDraftBlockText(database, artifactId, resumen.id, "Edicion humana");
        await waitSaved(page, 20_000);
        await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");

        const h1Id = await page.locator(".doc-editor-content h1").first().getAttribute("data-node-id");
        assert.ok(h1Id !== null && h1Id.length > 0);
        await titleInput.fill("Propuesta renombrada");
        await page.keyboard.press("Enter");
        await waitHeadingText(page, h1Id, "Propuesta renombrada");
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitStoredTitleValue(storedTitleOf, "Propuesta renombrada");
        await waitSaved(page, 20_000);

        const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
        await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
        await page.keyboard.type("Alcance humano");
        await waitDraftBlockText(database, artifactId, alcance.id, "Alcance humano");
        await waitSaved(page, 20_000);
        await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");

        const remoteBaseSeq = (await draftState(database, artifactId)).seq;
        const remoteDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: remoteBaseSeq,
          idempotencyKey: `combined-remote-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: cierre.id }, markdown: "Entrega remota MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(remoteDelivery.error, undefined, JSON.stringify(remoteDelivery));
        await page.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega remota MCP.",
          cierre.id,
          { timeout: 20_000 },
        );
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        await waitSaved(page, 20_000);
        const requestsBeforeLocalUndo = generationRequests.length;

        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
        await waitSaved(page, 20_000);
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${cierre.id}"]`).textContent(),
          "Entrega remota MCP.",
          "undo of the reservation edit keeps the remote delivery",
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${resumen.id}"]`).textContent(),
          "Edicion humana",
          "undo of one reservation keeps the other human edit",
        );
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitHeadingText(page, h1Id, "Propuesta renombrada");

        await page.keyboard.press(undoKey);
        await waitHeadingText(page, h1Id, "Propuesta inicial");
        await waitHeaderTitle(page, "Propuesta inicial");
        await waitStoredTitleValue(storedTitleOf, "Propuesta inicial");
        await waitSaved(page, 20_000);
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        assert.equal(
          await page
            .locator(`.doc-editor-content [data-node-id="${alcance.id}"]`)
            .getAttribute("data-reservation-state"),
          "pending",
          "the reservation undo entry stays separate from the rename undo",
        );

        await page.keyboard.press(redoKey);
        await waitHeadingText(page, h1Id, "Propuesta renombrada");
        await waitHeaderTitle(page, "Propuesta renombrada");
        await waitStoredTitleValue(storedTitleOf, "Propuesta renombrada");
        await waitSaved(page, 20_000);
        await waitDraftBlockText(database, artifactId, cierre.id, "Entrega remota MCP.");
        assert.equal(
          await page
            .locator(`.doc-editor-content [data-node-id="${alcance.id}"]`)
            .getAttribute("data-reservation-state"),
          "pending",
        );
        assert.equal(
          generationRequests.length,
          requestsBeforeLocalUndo,
          "no generation session read happens between undo, rename redo and immediate delivery",
        );
        const immediateBaseSeq = (await draftState(database, artifactId)).seq;
        await owner.context.close();

        const immediateDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: immediateBaseSeq,
          idempotencyKey: `combined-immediate-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: alcance.id }, markdown: "Entrega inmediata MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(immediateDelivery.error, undefined, JSON.stringify(immediateDelivery));
        const immediateGeneration = immediateDelivery.generation as {
          reservations: { id: string; state: string }[];
          remaining: string[];
        };
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === alcance.id)?.state, "completed");
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === cierre.id)?.state, "completed");
        assert.equal(immediateGeneration.reservations.find((entry) => entry.id === resumen.id)?.state, "withdrawn");
        assert.deepEqual(immediateGeneration.remaining, []);
        const finalDraft = await waitDraftBlockText(database, artifactId, alcance.id, "Entrega inmediata MCP.");
        assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Edicion humana");
        assert.equal(draftBlockTextOf(finalDraft.state, cierre.id), "Entrega remota MCP.");
        assert.equal(await storedTitleOf(), "Propuesta renombrada");

        const openFromLibrary = async (
          cookie: string,
          viaMenu: boolean,
        ): Promise<{ context: BrowserContext; page: Page }> => {
          const session = await openLibrarySession({
            browser,
            origin: uiUrl,
            cookie,
            minimumRows: 1,
            viewport: { width: 1200, height: 800 },
          });
          const libraryPage = session.page;
          if (viaMenu) {
            await libraryPage.getByRole("button", { name: "More actions for Propuesta renombrada" }).click();
            await libraryPage.getByRole("menuitem", { name: "Open" }).click();
          } else {
            await libraryPage.getByRole("row").filter({ hasText: "Propuesta renombrada" }).first().click();
          }
          await libraryPage.waitForURL((url) => url.pathname === `/edit/${artifactId}`, { timeout: 20_000 });
          await libraryPage.waitForSelector(".doc-editor-content", { timeout: 20_000 });
          for (const [id, expected] of [
            [resumen.id, "Edicion humana"],
            [alcance.id, "Entrega inmediata MCP."],
            [cierre.id, "Entrega remota MCP."],
          ] as const) {
            await libraryPage.waitForFunction(
              ({ nodeId, text }) =>
                document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent === text,
              { nodeId: id, text: expected },
              { timeout: 20_000 },
            );
          }
          return session;
        };

        const ownerLibrary = await openFromLibrary(ownerCookie, true);
        try {
          await ownerLibrary.page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await waitHeaderTitle(ownerLibrary.page, "Propuesta renombrada");
          await waitHeadingText(ownerLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(await ownerLibrary.page.getByLabel("Document title").isEditable(), true);
          assert.equal(
            (await ownerLibrary.page.locator(".doc-editor-content").innerText()).includes("[!pending]"),
            false,
          );
        } finally {
          await ownerLibrary.context.close();
        }

        const editorLibrary = await openFromLibrary(editorCookie, false);
        try {
          await waitHeaderTitle(editorLibrary.page, "Propuesta renombrada");
          await waitHeadingText(editorLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(
            await editorLibrary.page.getByLabel("Document title").isEditable(),
            false,
            "editor sees title but cannot rename",
          );
          const editorContent = await editorLibrary.page.evaluate(() =>
            document.querySelector(".doc-editor-content")?.getAttribute("contenteditable"),
          );
          assert.notEqual(editorContent, "false", "editor content remains editable");
        } finally {
          await editorLibrary.context.close();
        }

        const readerLibrary = await openFromLibrary(readerCookie, false);
        try {
          await waitHeaderTitle(readerLibrary.page, "Propuesta renombrada");
          await waitHeadingText(readerLibrary.page, h1Id, "Propuesta renombrada");
          assert.equal(await readerLibrary.page.getByLabel("Document title").count(), 0, "reader has no title input");
          const readerState = await readerLibrary.page.evaluate(() => {
            const content = document.querySelector(".doc-editor-content");
            return {
              ariaReadOnly: content?.getAttribute("aria-readonly") ?? null,
              editable: content?.getAttribute("contenteditable") ?? null,
            };
          });
          assert.equal(readerState.ariaReadOnly, "true", "reader content is exposed as read-only");
          assert.notEqual(readerState.editable, "true", "reader content is not editable");
        } finally {
          await readerLibrary.context.close();
        }
      } finally {
        if (browser.isConnected()) await owner.context.close().catch(() => undefined);
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1f immediate redo after MCP delivery never overwrites the delivered reservation and preserves independent history",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1f] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1f Redo Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1f Redo Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Carrera",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `redo-race-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      const cierre = reservations[2];
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor')`,
        [artifactId, editorAccount.userId, ownerAccount.userId],
      );
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const redoKey = process.platform === "darwin" ? "Shift+Meta+z" : "Shift+Control+z";
      const owner = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        blockGenerationStream: true,
      });
      const second = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const page = owner.page;
      const secondPage = second.page;
      try {
        await page.route("**/generation/**", (route) => route.abort());
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        await waitReservationPendingBadge(secondPage, resumen.id, "Resumen");
        const resumenCenter = await reservationBadgeCenter(page, resumen.id);
        await page.mouse.click(resumenCenter.x, resumenCenter.y);
        await page.keyboard.type("Humano A");
        await waitDraftBlockText(database, artifactId, resumen.id, "Humano A");
        await waitSaved(page, 20_000);
        const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
        await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
        await page.keyboard.type("Humano B");
        await waitDraftBlockText(database, artifactId, alcance.id, "Humano B");
        await waitSaved(page, 20_000);

        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, alcance.id, "Alcance");
        await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
        await waitSaved(page, 20_000);
        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, resumen.id, "Resumen");
        const restored = await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
        await waitSaved(page, 20_000);
        assert.equal(draftBlockTextOf(restored.state, alcance.id), "[!pending] Alcance");
        await waitReservationPendingBadge(secondPage, alcance.id, "Alcance");

        const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: restored.seq,
          idempotencyKey: `redo-race-delivery-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega agente MCP.\n" }],
          generation: { sessionId },
        });
        assert.equal(delivery.error, undefined, JSON.stringify(delivery));
        await page.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega agente MCP.",
          resumen.id,
          { timeout: 20_000 },
        );
        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          () => {
            const notice = document.querySelector(".doc-notice")?.textContent ?? "";
            const text = document.querySelector(".doc-editor-content p[data-node-id]")?.textContent ?? "";
            return notice.includes("changed in another session") || text === "Humano A";
          },
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${resumen.id}"]`).textContent(),
          "Entrega agente MCP.",
          "immediate redo never replaces the delivered reservation",
        );
        const noticeText = await page.locator(".doc-notice").textContent();
        assert.equal(
          noticeText?.includes("changed in another session"),
          true,
          `the skipped redo is not silent: ${JSON.stringify(noticeText)}`,
        );
        await waitDraftBlockText(database, artifactId, resumen.id, "Entrega agente MCP.");
        await secondPage.waitForFunction(
          (id) =>
            document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega agente MCP.",
          resumen.id,
          { timeout: 20_000 },
        );

        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Humano B",
          alcance.id,
          { timeout: 20_000 },
        );
        const afterHistoryRedo = await waitDraftBlockText(database, artifactId, alcance.id, "Humano B");
        assert.equal(draftBlockTextOf(afterHistoryRedo.state, resumen.id), "Entrega agente MCP.");
        await secondPage.waitForFunction(
          ({ resumenId, alcanceId }) =>
            document.querySelector(`.doc-editor-content [data-node-id="${resumenId}"]`)?.textContent ===
              "Entrega agente MCP." &&
            document.querySelector(`.doc-editor-content [data-node-id="${alcanceId}"]`)?.textContent === "Humano B",
          { resumenId: resumen.id, alcanceId: alcance.id },
          { timeout: 20_000 },
        );

        const cierreCenter = await reservationBadgeCenter(page, cierre.id);
        await page.mouse.click(cierreCenter.x, cierreCenter.y);
        await page.keyboard.type("Humano C");
        await waitDraftBlockText(database, artifactId, cierre.id, "Humano C");
        await waitSaved(page, 20_000);
        await page.keyboard.press(undoKey);
        await waitReservationPendingBadge(page, cierre.id, "Cierre");
        await waitDraftBlockText(database, artifactId, cierre.id, "[!pending] Cierre");
        await waitSaved(page, 20_000);
        await page.keyboard.press(redoKey);
        await page.waitForFunction(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Humano C",
          cierre.id,
          { timeout: 20_000 },
        );
        const finalDraft = await waitDraftBlockText(database, artifactId, cierre.id, "Humano C");
        assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Entrega agente MCP.");
        assert.equal(draftBlockTextOf(finalDraft.state, alcance.id), "Humano B");
        assert.equal(JSON.stringify(finalDraft.state).includes("[!pending]"), false);

        await page.reload({ waitUntil: "domcontentloaded" });
        await secondPage.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        await secondPage.waitForSelector(".doc-editor-content", { timeout: 10_000 });
        for (const current of [page, secondPage]) {
          await current.waitForFunction(
            ({ resumenId, alcanceId, cierreId }) =>
              document.querySelector(`.doc-editor-content [data-node-id="${resumenId}"]`)?.textContent ===
                "Entrega agente MCP." &&
              document.querySelector(`.doc-editor-content [data-node-id="${alcanceId}"]`)?.textContent === "Humano B" &&
              document.querySelector(`.doc-editor-content [data-node-id="${cierreId}"]`)?.textContent === "Humano C",
            { resumenId: resumen.id, alcanceId: alcance.id, cierreId: cierre.id },
            { timeout: 20_000 },
          );
          const inner = await current.locator(".doc-editor-content").innerText();
          assert.equal(inner.includes("[!pending]"), false);
        }
      } finally {
        await owner.context.close();
        await second.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
