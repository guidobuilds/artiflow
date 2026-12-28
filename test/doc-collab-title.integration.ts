import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium, type Page } from "playwright-core";

import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserWindow,
  conflictSeen,
  draftState,
  heading,
  moveBlockUp,
  nodeIdOf,
  okState,
  openEditor,
  paragraph,
  paragraphTexts,
  placeCaretAtEnd,
  rawState,
  readHeaderTitle,
  seedArtifact,
  selectUntilEditorHolds,
  SKIP_BROWSER,
  startHarness,
  typeBurst,
  waitBlockOrder,
  waitHeaderTitle,
  waitHeadingText,
  waitParagraphs,
  waitSaved,
  watchConflicts,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

declare const window: BrowserWindow;

const waitForBoldText = async (page: Page, nodeId: string, expected: string, timeout = 15_000): Promise<void> => {
  await page.waitForFunction(
    ({ id, text }) =>
      Array.from(document.querySelectorAll(`.doc-editor-content [data-node-id="${id}"] strong`)).some(
        (node) => node.textContent === text,
      ),
    { id: nodeId, text: expected },
    { timeout },
  );
};

test(
  "C1b Enter in the title moves focus to the content and applying a style returns focus to the caret",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Focus Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const titleId = nodeIdOf(701);
      const bodyId = nodeIdOf(702);
      const state = okState(
        rawState([heading(titleId, "Untitled document", 1, { titleLink: true }), paragraph(bodyId, "")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: ownerAccount.userId,
        state,
        title: "Untitled document",
      });
      const { context, page } = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
      });
      try {
        await page.waitForFunction(
          () => document.activeElement?.getAttribute("aria-label") === "Document title",
          null,
          {
            timeout: 5_000,
          },
        );
        await page.keyboard.type("Plan nuevo");
        await page.keyboard.press("Enter");
        await page.keyboard.type("Cuerpo tras Enter");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter",
          bodyId,
          { timeout: 5_000 },
        );
        const afterEnter = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterEnter.editorFocused, true, "Enter in the title moves focus to the editor");
        assert.ok(
          (afterEnter.selectionText ?? "").includes("Cuerpo tras Enter"),
          "the next keystrokes land in the paragraph",
        );
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Plan nuevo",
          null,
          {
            timeout: 5_000,
          },
        );
        const titleInput = page.getByLabel("Document title");
        assert.equal(await titleInput.inputValue(), "Plan nuevo", "header shows the committed title");

        const body = page.locator(`.doc-editor-content [data-node-id="${bodyId}"]`);
        await body.click();
        await page.keyboard.press("End");
        await page.keyboard.type("!");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter!",
          bodyId,
          { timeout: 5_000 },
        );
        await page.getByRole("button", { name: /Text style/ }).click();
        const styleMenu = page.getByRole("menu", { name: "Text style" });
        await styleMenu.waitFor({ state: "visible", timeout: 5_000 });
        await styleMenu.getByRole("menuitem", { name: "Heading 2" }).click();
        await page.waitForFunction(
          (nodeId) => {
            const block = document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`);
            return block?.tagName === "H2" && block.textContent === "Cuerpo tras Enter!";
          },
          bodyId,
          { timeout: 5_000 },
        );
        const afterStyle = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterStyle.editorFocused, true, "applying a style returns focus to the editor");
        assert.ok(
          (afterStyle.selectionText ?? "").includes("Cuerpo tras Enter!"),
          "applying a style keeps the caret in the block",
        );
        await page.keyboard.type(" Listo");
        await page.waitForFunction(
          (nodeId) =>
            document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent ===
            "Cuerpo tras Enter! Listo",
          bodyId,
          { timeout: 5_000 },
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1b editing the linked H1 updates the document title and a header rename updates the H1",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Title Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const titleId = nodeIdOf(801);
      const bodyId = nodeIdOf(802);
      const state = okState(
        rawState([heading(titleId, "Titulo inicial", 1, { titleLink: true }), paragraph(bodyId, "Cuerpo")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: ownerAccount.userId,
        state,
        title: "Titulo inicial",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const { context, page } = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
      });
      try {
        const titleInput = page.getByLabel("Document title");
        const h1 = page.locator(`.doc-editor-content [data-node-id="${titleId}"]`);
        await h1.click();
        await page.keyboard.press("End");
        await page.keyboard.type(" ampliado");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Titulo inicial ampliado",
          null,
          { timeout: 5_000 },
        );
        await page.waitForFunction(
          () =>
            (document.querySelector('input[aria-label="Document title"]') as unknown as { value: string } | null)
              ?.value === "Titulo inicial ampliado",
          null,
          { timeout: 5_000 },
        );
        assert.equal(await titleInput.inputValue(), "Titulo inicial ampliado", "header follows the edited H1");
        await waitStoredTitle("Titulo inicial ampliado");
        const afterH1 = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return {
            editorFocused: document.activeElement === editor,
            selectionText: window.getSelection()?.anchorNode?.textContent ?? null,
          };
        });
        assert.equal(afterH1.editorFocused, true, "editing the H1 keeps focus in the editor");
        assert.ok(
          (afterH1.selectionText ?? "").includes("Titulo inicial ampliado"),
          "editing the H1 keeps the caret in place",
        );
        await page.keyboard.type("!");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Titulo inicial ampliado!",
          null,
          { timeout: 5_000 },
        );
        await page.waitForFunction(
          () =>
            (document.querySelector('input[aria-label="Document title"]') as unknown as { value: string } | null)
              ?.value === "Titulo inicial ampliado!",
          null,
          { timeout: 5_000 },
        );
        await waitStoredTitle("Titulo inicial ampliado!");

        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 8_000 });
        await page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        assert.equal(
          await page.locator(`.doc-editor-content [data-node-id="${titleId}"]`).textContent(),
          "Titulo inicial ampliado!",
          "H1 persists after reload",
        );
        assert.equal(
          await page.getByLabel("Document title").inputValue(),
          "Titulo inicial ampliado!",
          "title persists after reload",
        );

        await page.getByLabel("Document title").fill("Nombre superior");
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => document.querySelector(".doc-editor-content h1")?.textContent === "Nombre superior",
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page.getByLabel("Document title").inputValue(),
          "Nombre superior",
          "header keeps the new title",
        );
        await waitStoredTitle("Nombre superior");
        const afterRename = await page.evaluate(() => {
          const editor = document.querySelector(".doc-editor-content");
          return { editorFocused: document.activeElement === editor };
        });
        assert.equal(afterRename.editorFocused, true, "Enter in the title leaves focus in the editor after rename");
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 combined two-session regression keeps writing, formatting, block order, undo and reload without duplicate title writes on remote H1",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1 Joint Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1 Joint Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const titleId = nodeIdOf(901);
      const paragraphA = nodeIdOf(902);
      const paragraphB = nodeIdOf(903);
      const movedId = nodeIdOf(904);
      const lastId = nodeIdOf(905);
      const orderState = okState(
        rawState([
          heading(titleId, "Titulo conjunto", 1, { titleLink: true }),
          paragraph(paragraphA, "A: "),
          paragraph(paragraphB, "B: "),
          paragraph(movedId, "Mover"),
          paragraph(lastId, "Ultimo"),
        ]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: orderState,
        title: "Titulo conjunto",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const titlePatches: { page: string; body: string }[] = [];
      const watchTitlePatches = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titlePatches.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      watchTitlePatches(oa.page, "a");
      watchTitlePatches(ob.page, "b");
      await watchConflicts(oa.page);
      await watchConflicts(ob.page);
      const initialOrder = [titleId, paragraphA, paragraphB, movedId, lastId];
      const movedOrder = [titleId, paragraphA, movedId, paragraphB, lastId];

      await placeCaretAtEnd(oa.page, paragraphA);
      await placeCaretAtEnd(ob.page, paragraphB);
      const expectedA: string[] = [];
      const expectedB: string[] = [];
      for (let round = 1; round <= 3; round += 1) {
        const tokenA = `a${round}; `;
        const tokenB = `b${round}; `;
        expectedA.push(tokenA);
        expectedB.push(tokenB);
        await Promise.all([typeBurst(oa.page, tokenA, 60, 120), typeBurst(ob.page, tokenB, 60, 120)]);
      }
      const textA = `A: ${expectedA.join("")}`;
      const textB = `B: ${expectedB.join("")}`;
      await waitParagraphs(oa.page, [textA, textB], 20_000);
      await waitParagraphs(ob.page, [textA, textB], 20_000);
      assert.equal(await conflictSeen(oa.page), 0, "session A had no spurious conflict while writing");
      assert.equal(await conflictSeen(ob.page), 0, "session B had no spurious conflict while writing");
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await moveBlockUp(oa.page, movedId);
      await waitBlockOrder(oa.page, movedOrder, 20_000);
      await waitBlockOrder(ob.page, movedOrder, 20_000);
      await placeCaretAtEnd(ob.page, lastId);
      await ob.page.keyboard.type("!");
      await waitParagraphs(oa.page, ["Ultimo!"], 20_000);
      await waitParagraphs(ob.page, ["Ultimo!"], 20_000);
      await waitBlockOrder(oa.page, movedOrder, 20_000);
      await waitBlockOrder(ob.page, movedOrder, 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const afterMoveAndType = await draftState(database, artifactId);
      assert.deepEqual(
        afterMoveAndType.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
        "typing after a remote move keeps the moved order",
      );

      await oa.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitBlockOrder(oa.page, initialOrder, 20_000);
      await waitBlockOrder(ob.page, initialOrder, 20_000);
      await waitParagraphs(oa.page, [textA, textB, "Ultimo!"], 20_000);
      await waitParagraphs(ob.page, [textA, textB, "Ultimo!"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const afterUndo = await draftState(database, artifactId);
      assert.deepEqual(
        afterUndo.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
        "undo restores the original order and keeps later text",
      );

      await placeCaretAtEnd(ob.page, paragraphA);
      await ob.page.getByRole("button", { name: "Bold" }).click();
      await ob.page.keyboard.type("negrita");
      await ob.page.getByRole("button", { name: "Bold" }).click();
      await ob.page.keyboard.type(" normal");
      const formattedA = `${textA}negrita normal`;
      await waitParagraphs(oa.page, [formattedA], 20_000);
      await waitParagraphs(ob.page, [formattedA], 20_000);
      await waitForBoldText(oa.page, paragraphA, "negrita");
      await waitForBoldText(ob.page, paragraphA, "negrita");
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      assert.equal(
        titlePatches.length,
        0,
        `typing, moving and formatting do not write artifact metadata: ${JSON.stringify(titlePatches)}`,
      );
      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type(" A");
      await waitHeadingText(oa.page, titleId, "Titulo conjunto A");
      await waitHeadingText(ob.page, titleId, "Titulo conjunto A");
      await waitStoredTitle("Titulo conjunto A");
      await oa.page.waitForTimeout(900);
      assert.equal(
        titlePatches.filter((patch) => patch.page === "a").length,
        1,
        `editing the H1 renames once: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches.filter((patch) => patch.page === "b").length,
        0,
        `the remote H1 change does not trigger a title write: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(await oa.page.getByLabel("Document title").inputValue(), "Titulo conjunto A");

      await oa.page.getByLabel("Document title").fill("Nombre final");
      await oa.page.keyboard.press("Enter");
      await waitHeadingText(oa.page, titleId, "Nombre final");
      await waitHeadingText(ob.page, titleId, "Nombre final");
      await waitStoredTitle("Nombre final");
      await oa.page.waitForTimeout(900);
      assert.equal(
        titlePatches.filter((patch) => patch.page === "a").length,
        2,
        `renaming from the header writes once: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches.filter((patch) => patch.page === "b").length,
        0,
        `the remote title and H1 change do not trigger a second session write: ${JSON.stringify(titlePatches)}`,
      );
      assert.equal(
        titlePatches[1]?.body.includes("Nombre final"),
        true,
        `the second write carries the new title: ${JSON.stringify(titlePatches)}`,
      );

      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, initialOrder, 20_000);
      await waitBlockOrder(ob.page, initialOrder, 20_000);
      await waitHeadingText(oa.page, titleId, "Nombre final");
      await waitHeadingText(ob.page, titleId, "Nombre final");
      await waitParagraphs(oa.page, [formattedA, textB, "Ultimo!"], 20_000);
      await waitParagraphs(ob.page, [formattedA, textB, "Ultimo!"], 20_000);
      await waitForBoldText(oa.page, paragraphA, "negrita");
      await waitForBoldText(ob.page, paragraphA, "negrita");
      assert.equal(await oa.page.getByLabel("Document title").inputValue(), "Nombre final");
      assert.equal(await ob.page.getByLabel("Document title").inputValue(), "Nombre final");
      assert.equal(titlePatches.filter((patch) => patch.page === "b").length, 0);
      const finalStored = await draftState(database, artifactId);
      assert.deepEqual(
        finalStored.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
        "reload keeps block order",
      );
      const finalText = JSON.stringify(finalStored.state);
      assert.equal(finalText.includes("negrita"), true);
      assert.equal(finalText.includes('"type":"bold"'), true);
      assert.deepEqual(paragraphTexts(finalStored.state), [formattedA, textB, "Mover", "Ultimo!"]);
      await oa.context.close();
      await ob.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 title contract keeps rename to the owner, lets editor H1 stay independent, shows authorized renames in remote headers and surfaces errors without writes",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1 Title Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1 Title Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "C1 Title Reader" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const readerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, readerAccount);
      const titleId = nodeIdOf(1101);
      const bodyId = nodeIdOf(1102);
      const initialState = okState(
        rawState([heading(titleId, "Titulo inicial", 1, { titleLink: true }), paragraph(bodyId, "Cuerpo")]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        readerId: readerAccount.userId,
        state: initialState,
        title: "Titulo inicial",
      });
      const storedTitle = async (): Promise<string> => {
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        return rows.rows[0]?.title ?? "";
      };
      const waitStoredTitle = async (expected: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        let current = await storedTitle();
        while (current !== expected && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          current = await storedTitle();
        }
        assert.equal(current, expected, `stored artifact title becomes "${expected}"`);
      };
      const titleWrites: { page: string; body: string }[] = [];
      const watchTitleWrites = (page: Page, label: string): void => {
        page.on("request", (request) => {
          if (request.method() === "PATCH" && request.url().includes(`/api/artifacts/${artifactId}/metadata`)) {
            titleWrites.push({ page: label, body: request.postData() ?? "" });
          }
        });
      };
      const oa = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      const or = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
      });
      watchTitleWrites(oa.page, "owner");
      watchTitleWrites(ob.page, "editor");
      watchTitleWrites(or.page, "reader");
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;

      assert.equal(await readHeaderTitle(or.page), "Titulo inicial");
      assert.equal(await or.page.getByLabel("Document title").count(), 0, "reader has no title input");
      const readerState = await or.page.evaluate(() => {
        const content = document.querySelector(".doc-editor-content");
        return {
          ariaReadOnly: content?.getAttribute("aria-readonly") ?? null,
          editable: content?.getAttribute("contenteditable") ?? null,
        };
      });
      assert.equal(readerState.ariaReadOnly, "true", "reader content is exposed as read-only");
      assert.notEqual(readerState.editable, "true", "reader content is not editable");
      assert.equal(await ob.page.getByLabel("Document title").isEditable(), false, "editor cannot edit the name");
      assert.equal(await oa.page.getByLabel("Document title").isEditable(), true, "owner edits the name");

      await placeCaretAtEnd(ob.page, bodyId);
      await oa.page.getByLabel("Document title").fill("Nombre autorizado");
      await oa.page.keyboard.press("Enter");
      await waitHeaderTitle(oa.page, "Nombre autorizado");
      await waitHeaderTitle(ob.page, "Nombre autorizado");
      await waitHeaderTitle(or.page, "Nombre autorizado");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado");
      await waitStoredTitle("Nombre autorizado");
      assert.equal(writesOf("owner"), 1, `one authorized owner write: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      const editorFocused = await ob.page.evaluate(
        () => document.activeElement === document.querySelector(".doc-editor-content"),
      );
      assert.equal(editorFocused, true, "remote title update keeps the editor focused");
      await ob.page.keyboard.type(" sigue");
      await waitParagraphs(oa.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(ob.page, ["Cuerpo sigue"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type(" H1");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1");
      await waitStoredTitle("Nombre autorizado H1");
      await waitHeaderTitle(ob.page, "Nombre autorizado H1");
      await waitHeaderTitle(or.page, "Nombre autorizado H1");
      await oa.page.waitForTimeout(900);
      assert.equal(writesOf("owner"), 2, `authorized H1 link renames once: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0, "remote H1 rename never writes from the editor session");
      assert.equal(writesOf("reader"), 0, "reader never writes metadata");

      await placeCaretAtEnd(ob.page, titleId);
      await ob.page.keyboard.type(" editado");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado");
      await ob.page.waitForTimeout(1_000);
      assert.equal(await storedTitle(), "Nombre autorizado H1", "collaborator H1 edit does not rename the artifact");
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(ob.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(or.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, `editor H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0, `editor H1 edit sends no forbidden PATCH: ${JSON.stringify(titleWrites)}`);
      assert.equal(
        await ob.page.locator('[data-toast-tone="error"]').count(),
        0,
        "editor H1 edit shows no rename error",
      );
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);

      await placeCaretAtEnd(oa.page, titleId);
      await oa.page.keyboard.type("!");
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");
      await oa.page.waitForTimeout(900);
      assert.equal(await storedTitle(), "Nombre autorizado H1", "independent heading does not rename the artifact");
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, `independent heading edit sends no write: ${JSON.stringify(titleWrites)}`);

      await oa.page.getByLabel("Document title").fill("");
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () =>
          (document.querySelector('[data-toast-tone="error"]')?.textContent ?? "").includes("Enter a title to save"),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, "empty title never sends a PATCH");

      const tooLong = "x".repeat(201);
      await oa.page.getByLabel("Document title").fill(tooLong);
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () =>
          (document.querySelector('[data-toast-tone="error"]')?.textContent ?? "").includes(
            "Titles are limited to 200 characters",
          ),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 2, "too long title never sends a PATCH");

      const metadataPattern = `**/api/artifacts/${artifactId}/metadata`;
      await oa.page.route(metadataPattern, async (route) => {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "rename_failed" }),
        });
      });
      await oa.page.getByLabel("Document title").fill("Nombre caido");
      await oa.page.keyboard.press("Enter");
      await oa.page.waitForFunction(
        () =>
          (document.querySelector('[data-toast-tone="error"]')?.textContent ?? "").includes(
            "The name could not be saved. Press Enter to try again.",
          ),
        null,
        { timeout: 4_000 },
      );
      assert.equal(await readHeaderTitle(oa.page), "Nombre autorizado H1");
      assert.equal(await storedTitle(), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(ob.page), "Nombre autorizado H1");
      assert.equal(await readHeaderTitle(or.page), "Nombre autorizado H1");
      assert.equal(writesOf("owner"), 3, "failed rename attempted once and did not repeat");
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.page.unroute(metadataPattern);

      await oa.page.getByLabel("Document title").fill("Nombre final");
      await oa.page.keyboard.press("Enter");
      await waitHeaderTitle(oa.page, "Nombre final");
      await waitHeaderTitle(ob.page, "Nombre final");
      await waitHeaderTitle(or.page, "Nombre final");
      await waitStoredTitle("Nombre final");
      await oa.page.waitForTimeout(900);
      assert.equal(writesOf("owner"), 4, `retry after error writes once: ${JSON.stringify(titleWrites)}`);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.page.waitForFunction(
        () => (document.querySelector('[data-toast-tone="info"]')?.textContent ?? "").includes("independent"),
        null,
        { timeout: 4_000 },
      );
      const noticeLocator = oa.page.locator('[data-toast-live="status"]');
      assert.equal(await noticeLocator.getAttribute("role"), "status", "independent heading hint is a status");
      assert.equal(
        await noticeLocator.getAttribute("aria-live"),
        "polite",
        "independent heading hint is a polite live region",
      );
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");

      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await or.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await or.page.waitForSelector(".doc-editor-content");
      await waitHeaderTitle(oa.page, "Nombre final", 20_000);
      await waitHeaderTitle(ob.page, "Nombre final", 20_000);
      await waitHeaderTitle(or.page, "Nombre final", 20_000);
      await waitHeadingText(oa.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(ob.page, titleId, "Nombre autorizado H1 editado!");
      await waitHeadingText(or.page, titleId, "Nombre autorizado H1 editado!");
      await waitParagraphs(oa.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(ob.page, ["Cuerpo sigue"], 20_000);
      await waitParagraphs(or.page, ["Cuerpo sigue"], 20_000);
      assert.equal(await ob.page.getByLabel("Document title").isEditable(), false, "editor name stays read-only");
      assert.equal(await readHeaderTitle(or.page), "Nombre final");
      assert.equal(await storedTitle(), "Nombre final");
      assert.equal(writesOf("owner"), 4);
      assert.equal(writesOf("editor"), 0);
      assert.equal(writesOf("reader"), 0);
      await oa.context.close();
      await ob.context.close();
      await or.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1 independent H1 never relinks by matching title text across reload, remote edit and owner rename",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "H1 Link Independent Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "H1 Link Independent Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, editorAccount);
      const titleId = nodeIdOf(1201);
      const bodyId = nodeIdOf(1202);
      const state = okState(rawState([heading(titleId, "H1 independiente", 1), paragraph(bodyId, "Cuerpo")]));
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "Titulo del doc",
      });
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
      const replaceHeading = async (page: Page, text: string): Promise<void> => {
        await selectUntilEditorHolds({
          page,
          nodeId: titleId,
          attempt: async () => {
            await page.keyboard.press("End");
            await page.keyboard.press("Shift+Home");
          },
        });
        await page.keyboard.press("Backspace");
        if (text.length > 0) await page.keyboard.type(text);
      };
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const editor = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      watchTitleWrites(owner.page, "owner");
      watchTitleWrites(editor.page, "editor");
      const writesOf = (label: string): number => titleWrites.filter((entry) => entry.page === label).length;
      try {
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type(" extra");
        await waitHeadingText(owner.page, titleId, "H1 independiente extra");
        await waitHeadingText(editor.page, titleId, "H1 independiente extra");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "independent H1 edit does not rename the artifact");
        assert.equal(await readHeaderTitle(owner.page), "Titulo del doc");
        assert.equal(
          writesOf("owner"),
          0,
          `independent H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await replaceHeading(editor.page, "Titulo del doc");
        await waitHeadingText(owner.page, titleId, "Titulo del doc");
        await waitHeadingText(editor.page, titleId, "Titulo del doc");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc");
        assert.equal(writesOf("owner"), 0, "remote H1 edit to the current title sends no metadata write");
        assert.equal(writesOf("editor"), 0, "editor H1 edit never writes metadata");

        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type("!");
        await waitHeadingText(owner.page, titleId, "Titulo del doc!");
        await waitHeadingText(editor.page, titleId, "Titulo del doc!");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "remote match does not relink the independent H1");
        assert.equal(
          writesOf("owner"),
          0,
          `owner edit after remote match sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await replaceHeading(editor.page, "Titulo del doc");
        await waitHeadingText(owner.page, titleId, "Titulo del doc");
        await waitHeadingText(editor.page, titleId, "Titulo del doc");
        await waitSaved(owner.page, 20_000);
        await waitSaved(editor.page, 20_000);
        await owner.page.reload({ waitUntil: "domcontentloaded" });
        await owner.page.waitForSelector(".doc-editor-content");
        await waitHeadingText(owner.page, titleId, "Titulo del doc", 20_000);
        await owner.page.waitForFunction(
          () =>
            document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
            document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
          null,
          { timeout: 20_000 },
        );
        await placeCaretAtEnd(owner.page, titleId);
        await owner.page.keyboard.type(" tras recarga");
        await waitHeadingText(owner.page, titleId, "Titulo del doc tras recarga");
        await waitHeadingText(editor.page, titleId, "Titulo del doc tras recarga");
        await owner.page.waitForTimeout(900);
        assert.equal(await storedTitle(), "Titulo del doc", "reload never relinks an independent H1 by title text");
        assert.equal(
          writesOf("owner"),
          0,
          `reloaded independent H1 edit sends no metadata write: ${JSON.stringify(titleWrites)}`,
        );

        await owner.page.getByLabel("Document title").fill("Nombre superior");
        await owner.page.keyboard.press("Enter");
        await waitHeaderTitle(owner.page, "Nombre superior");
        await waitHeaderTitle(editor.page, "Nombre superior", 20_000);
        await waitHeadingText(owner.page, titleId, "Titulo del doc tras recarga");
        await waitHeadingText(editor.page, titleId, "Titulo del doc tras recarga");
        await owner.page.waitForFunction(
          () => (document.querySelector('[data-toast-tone="info"]')?.textContent ?? "").includes("independent"),
          null,
          { timeout: 5_000 },
        );
        const rows = await database.pool.query<{ title: string }>(`select title from artifacts where id = $1`, [
          artifactId,
        ]);
        assert.equal(rows.rows[0]?.title, "Nombre superior");
        assert.equal(writesOf("owner"), 1, `only the header rename writes metadata: ${JSON.stringify(titleWrites)}`);
        assert.equal(writesOf("editor"), 0, "editor never writes metadata");
      } finally {
        await owner.context.close();
        await editor.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
