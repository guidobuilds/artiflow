import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { chromium, type Page } from "playwright-core";

import { type DocState } from "@artiflow/domain/doc";

import { publicResource } from "../apps/api/src/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserElement,
  type BrowserWindow,
  callMcp,
  draftBlockTextOf,
  draftState,
  earnToken,
  heading,
  type LiveGenerationView,
  nodeIdOf,
  okState,
  openEditor,
  paragraph,
  paragraphTexts,
  rawState,
  reservationBadgeCenter,
  seedArtifact,
  SKIP_BROWSER,
  startHarness,
  waitDraftBlockText,
  waitLiveReservationState,
  waitParagraphs,
  waitReservationPendingBadge,
  waitSaved,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

declare const window: BrowserWindow;

declare const Event: new (type: string) => unknown;

async function waitLiveGenerationStatus(
  apiUrl: string,
  cookie: string,
  artifactId: string,
  expected: string,
  timeout = 25_000,
): Promise<LiveGenerationView> {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/generation/live?tab=main`, {
      headers: { cookie },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 200) {
      const live = (await response.json()) as { generation?: LiveGenerationView };
      last = live.generation?.status;
      if (live.generation?.status === expected) return live.generation;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`generation never reached ${expected}: ${JSON.stringify(last)}`);
}

async function readerDocumentJson(
  apiUrl: string,
  cookie: string,
  artifactId: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document`, {
    headers: { cookie },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  return (await response.json()) as Record<string, unknown>;
}

type PublicParagraphSnapshot = {
  paragraphTexts: string[];
  text: string;
};

const readPublicParagraphSnapshot = async (apiUrl: string, token: string): Promise<PublicParagraphSnapshot> => {
  const response = await fetch(`${apiUrl}/api/share/${token}/generation`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    shareable?: { text?: string; doc?: { content?: { content?: { type?: string; text?: string }[] }[] } };
  };
  const content = body.shareable?.doc?.content ?? [];
  return {
    paragraphTexts: content.map((node) =>
      (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join(""),
    ),
    text: body.shareable?.text ?? "",
  };
};

const waitPublicParagraphs = async (
  apiUrl: string,
  token: string,
  expected: readonly string[],
  label: string,
  timeout = 20_000,
): Promise<PublicParagraphSnapshot> => {
  const deadline = Date.now() + timeout;
  let last: PublicParagraphSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await readPublicParagraphSnapshot(apiUrl, token);
    if (JSON.stringify(last.paragraphTexts) === JSON.stringify(expected)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: public paragraphs ${JSON.stringify(last?.paragraphTexts)} != ${JSON.stringify(expected)}`);
};

const caretOffsetIn = (page: Page, nodeId: string): Promise<number | null> =>
  page.evaluate((id) => {
    const element = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    const selection = window.getSelection();
    if (element === null || selection === null || selection.anchorNode === null) return null;
    if (!selection.isCollapsed || !element.contains(selection.anchorNode)) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range.toString().length;
  }, nodeId);

const placeCaretAt = async (
  page: Page,
  nodeId: string,
  position: { kind: "start" } | { kind: "end" } | { kind: "middle"; offset: number },
): Promise<void> => {
  const locator = page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).first();
  await locator.scrollIntoViewIfNeeded();
  const text = (await locator.textContent()) ?? "";
  const targetOffset = position.kind === "start" ? 0 : position.kind === "end" ? text.length : position.offset;
  await page.locator(".doc-editor-content").focus();
  await page.evaluate(
    ({ id, offset }) => {
      const element = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      if (element === null) throw new Error(`paragraph ${id} not found`);
      let remaining = offset;
      let targetNode: BrowserElement | null = null;
      let targetNodeOffset = offset;
      const find = (node: BrowserElement): boolean => {
        if (node.nodeType === 3) {
          const length = (node.textContent ?? "").length;
          if (remaining <= length) {
            targetNode = node;
            targetNodeOffset = remaining;
            return true;
          }
          remaining -= length;
          return false;
        }
        for (let index = 0; index < node.childNodes.length; index += 1) {
          const child = node.childNodes[index];
          if (child !== undefined && find(child)) return true;
        }
        return false;
      };
      const found = find(element);
      const range = document.createRange();
      if (!found || targetNode === null) {
        range.selectNodeContents(element);
        range.collapse(false);
      } else {
        range.setStart(targetNode, targetNodeOffset);
        range.collapse(true);
      }
      const selection = window.getSelection();
      if (selection === null) throw new Error("no document selection");
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    },
    { id: nodeId, offset: targetOffset },
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
  assert.equal(await caretOffsetIn(page, nodeId), targetOffset, `caret in paragraph ${nodeId} at ${targetOffset}`);
};

test(
  "D2 reservations render accessible state, human edits replace placeholders, and readers see the updated authorized document",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "D2 Editor" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);

      const waitDraft = async (
        artifactId: string,
        predicate: (state: DocState) => boolean,
        timeout = 20_000,
      ): Promise<{ seq: number; state: DocState }> => {
        const deadline = Date.now() + timeout;
        for (;;) {
          const row = await draftState(database, artifactId);
          if (predicate(row.state)) return row;
          if (Date.now() > deadline)
            throw new Error(
              `draft state did not converge for ${artifactId}: ${JSON.stringify(row.state).slice(0, 900)}`,
            );
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      const manualState = okState(
        rawState([
          heading(nodeIdOf(61), "Manual"),
          paragraph(nodeIdOf(62), "[!pending] Reserva humana"),
          paragraph(nodeIdOf(63), "Borrador manual visible"),
        ]),
      );
      const manualId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: manualState,
        title: "Manual literal",
      });
      const manualEditor = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: manualId,
        cookie: ownerCookie,
      });
      const literalSelector = `.doc-editor-content [data-node-id="${nodeIdOf(62)}"]`;
      await manualEditor.page.waitForFunction(
        (selector) => document.querySelector(selector)?.textContent === "[!pending] Reserva humana",
        literalSelector,
        { timeout: 20_000 },
      );
      const literalBefore = await manualEditor.page.evaluate((selector) => {
        const node = document.querySelector(selector);
        return {
          state: node?.getAttribute("data-reservation-state") ?? null,
          reservation: node?.getAttribute("data-reservation-id") ?? null,
          inner: node?.innerText ?? "",
        };
      }, literalSelector);
      assert.deepEqual(literalBefore, { state: null, reservation: null, inner: "[!pending] Reserva humana" });
      await manualEditor.page.locator(literalSelector).click();
      await manualEditor.page.keyboard.press("End");
      await manualEditor.page.keyboard.type(" x");
      await waitSaved(manualEditor.page, 20_000);
      await waitDraft(manualId, (state) => paragraphTexts(state).includes("[!pending] Reserva humana x"));
      const manualAfter = await draftState(database, manualId);
      assert.equal(paragraphTexts(manualAfter.state).includes("[!pending] Reserva humana x"), true);
      await manualEditor.context.close();

      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Reservas D2",
        kind: "doc",
        outline: [{ label: "Reserva humana" }, { label: "Entrega posterior" }, { label: "SECRETO-PENDIENTE" }],
        idempotencyKey: `reservations-start-${randomUUID()}`,
      });
      const d2ArtifactId = String(started.artifactId);
      const d2SessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, 3);
      const intent = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId: d2ArtifactId,
        idempotencyKey: `reservations-intent-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: reservations[0]!.id } },
      });
      assert.equal(intent.error, undefined);

      const d2 = await openEditor({
        browser,
        origin: uiUrl,
        artifactId: d2ArtifactId,
        cookie: ownerCookie,
      });
      const reservationId = reservations[0]!.id;
      await d2.page.waitForFunction(
        (id) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            node?.getAttribute("data-reservation-id") === id &&
            (node.innerText ?? "").includes("Agent is writing: Reserva humana") &&
            (node.innerText ?? "").includes("[!pending]") === false
          );
        },
        reservationId,
        { timeout: 20_000 },
      );
      const reservationNode = d2.page.locator(`.doc-editor-content [data-node-id="${reservationId}"]`);
      await reservationNode.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("Notas humanas");
      await waitSaved(d2.page, 20_000);
      await d2.page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas",
        reservationId,
        { timeout: 20_000 },
      );
      const humanEdit = await d2.page.evaluate((id) => {
        const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
        return {
          state: node?.getAttribute("data-reservation-state") ?? null,
          text: node?.textContent ?? "",
          inner: node?.innerText ?? "",
        };
      }, reservationId);
      assert.deepEqual(humanEdit, { state: null, text: "Notas humanas", inner: "Notas humanas" });

      const deadline = Date.now() + 20_000;
      let reconciled: Record<string, unknown> = {};
      while (Date.now() < deadline) {
        const liveResponse = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/generation/live?tab=main`, {
          headers: { cookie: ownerCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(liveResponse.status, 200);
        const live = (await liveResponse.json()) as {
          generation?: { currentIntent?: unknown; reservations?: { id: string; state: string }[] };
        };
        const row = live.generation?.reservations?.find((entry) => entry.id === reservationId);
        reconciled = { state: row?.state ?? null, intent: live.generation?.currentIntent ?? null };
        if (row?.state === "withdrawn" && live.generation?.currentIntent === null) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.deepEqual(reconciled, { state: "withdrawn", intent: null });

      const nodeTextOf = (state: DocState, nodeId: string): string => {
        const node = state.doc.content.find((entry) => entry.attrs.nodeId === nodeId);
        if (node === undefined || !("content" in node) || !Array.isArray(node.content)) return "";
        return node.content.map((child) => (child.type === "text" ? child.text : "")).join("");
      };
      const humanEdited = await waitDraft(
        d2ArtifactId,
        (state) => nodeTextOf(state, reservationId) === "Notas humanas",
      );
      assert.equal(nodeTextOf(humanEdited.state, reservationId), "Notas humanas");
      assert.equal(nodeTextOf(humanEdited.state, reservationId).includes("[!pending]"), false);

      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader'), ($4, $2, $3, 'reader')`,
        [d2ArtifactId, readerAccount.userId, ownerAccount.userId, manualId],
      );
      const readerDocument = async (artifactId: string): Promise<Record<string, unknown>> => {
        const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document`, {
          headers: { cookie: readerCookie },
          signal: AbortSignal.timeout(10_000),
        });
        assert.equal(response.status, 200);
        return (await response.json()) as Record<string, unknown>;
      };
      const d2ReaderBody = await readerDocument(d2ArtifactId);
      const d2ReaderJson = JSON.stringify(d2ReaderBody);
      assert.equal(d2ReaderBody.formatVersion, 2);
      assert.equal(d2ReaderBody.readOnly, true);
      assert.equal(d2ReaderJson.includes("Notas humanas"), true);
      assert.equal(d2ReaderJson.includes("Entrega posterior"), false);
      assert.equal(d2ReaderJson.includes("SECRETO-PENDIENTE"), false);
      assert.equal(d2ReaderJson.includes("NOTA-PRIVADA"), false);
      const manualReaderBody = await readerDocument(manualId);
      assert.equal(manualReaderBody.formatVersion, 2);
      const manualReaderDoc = manualReaderBody.doc as {
        content: { attrs?: { nodeId?: string }; content?: { type?: string; text?: string }[] }[];
      };
      const manualLiteralReader = manualReaderDoc.content.find((node) => node.attrs?.nodeId === nodeIdOf(62));
      assert.equal(
        (manualLiteralReader?.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join(""),
        "[!pending] Reserva humana x",
      );
      assert.equal(
        manualReaderDoc.content.some((node) =>
          (node.content ?? []).some((child) => child.text === "Borrador manual visible"),
        ),
        true,
      );

      const linkResponse = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/links`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(linkResponse.status, 201);
      const link = (await linkResponse.json()) as { id: string; token: string };
      const publicLiveResponse = await fetch(`${apiUrl}/api/share/${link.token}/generation`, {
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(publicLiveResponse.status, 200);
      const publicLiveText = await publicLiveResponse.text();
      assert.equal(publicLiveText.includes("Notas humanas"), false);
      assert.equal(publicLiveText.includes("SECRETO-PENDIENTE"), false);
      assert.equal(publicLiveText.includes("NOTA-PRIVADA"), false);
      const revoked = await fetch(`${apiUrl}/api/artifacts/${d2ArtifactId}/links/${link.id}`, {
        method: "DELETE",
        headers: { origin: uiUrl, cookie: ownerCookie, "content-type": "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(revoked.status, 200);

      const readerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const separator = readerCookie.indexOf("=");
      await readerContext.addCookies([
        {
          name: readerCookie.slice(0, separator),
          value: readerCookie.slice(separator + 1),
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const readerPage = await readerContext.newPage();
      const failedStatuses: number[] = [];
      readerPage.on("response", (response) => {
        if (response.status() >= 400) failedStatuses.push(response.status());
      });
      await readerPage.goto(`${uiUrl}/edit/${d2ArtifactId}`, { waitUntil: "domcontentloaded" });
      await readerPage.waitForSelector(".doc-editor-content", { timeout: 20_000 });
      await readerPage.waitForFunction(
        () => {
          const editor = document.querySelector(".doc-editor-content");
          return (
            editor?.getAttribute("role") === "document" &&
            editor?.getAttribute("aria-readonly") === "true" &&
            (editor.textContent ?? "").includes("Notas humanas")
          );
        },
        null,
        { timeout: 20_000 },
      );
      const readerView = await readerPage.evaluate(() => {
        const editor = document.querySelector(".doc-editor-content");
        return {
          shell: document.querySelector("[data-doc-editor]") !== null,
          text: editor?.textContent ?? "",
          inner: editor?.innerText ?? "",
        };
      });
      assert.equal(readerView.shell, true);
      assert.equal(readerView.inner.includes("Notas humanas"), true);
      assert.equal(readerView.inner.includes("[!pending]"), false);
      assert.equal(readerView.inner.includes("SECRETO-PENDIENTE"), false);
      assert.equal(readerView.inner.includes("Entrega posterior"), false);
      assert.deepEqual(failedStatuses, []);
      await readerContext.close();

      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId: d2ArtifactId,
        baseSeq: humanEdited.seq,
        idempotencyKey: `reservations-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: reservations[1]!.id },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId: d2SessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      const closed = await draftState(database, d2ArtifactId);
      const closedJson = JSON.stringify(closed.state);
      assert.equal(closedJson.includes("Notas humanas"), true);
      assert.equal(closedJson.includes("Entrega posterior desde MCP."), true);
      assert.equal(closedJson.includes("SECRETO-PENDIENTE"), false);
      assert.equal(closedJson.includes("[!pending] Reserva humana"), false);
      await d2.page.reload({ waitUntil: "domcontentloaded" });
      await d2.page.waitForSelector(".doc-editor-content");
      await d2.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        reservationId,
        { timeout: 20_000 },
      );
      await d2.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 badge click and touch write into that reservation without touching H1 or title, and keyboard undo restores pending atomically with no marker or reader leak",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Badge Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Badge Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Propuesta",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `badge-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const reservations = started.reservations as { id: string; label: string }[];
      const [resumen, alcance, cierre] = reservations;
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      const titleInput = page.locator('input[aria-label="Document title"]');
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta");
      assert.equal(await titleInput.inputValue(), "Propuesta");

      await page.locator(".doc-editor-content h1").click();
      await page.keyboard.press("End");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await page.waitForTimeout(700);
      await page.keyboard.type(" más");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano más");
      await waitSaved(page, 20_000);
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta", "H1 stays intact");
      assert.equal(await titleInput.inputValue(), "Propuesta", "document title stays intact");
      assert.equal(
        await page.evaluate(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent,
          resumen.id,
        ),
        "Humano más",
        "typing after the badge click lands in that reservation",
      );
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      assert.equal((await page.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const readerBeforeUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerBeforeUndo.includes("[!pending]"), false);
      assert.equal(readerBeforeUndo.includes("Resumen"), false, "reader never sees the pending reservation");

      await page.keyboard.press(undoKey);
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const afterUndoInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(afterUndoInner.includes("[!pending]"), false, "undo leaves no literal marker");
      assert.equal(afterUndoInner.includes("Humano"), false, "undo leaves no stray text");
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta", "undo keeps H1");
      assert.equal(await titleInput.inputValue(), "Propuesta", "undo keeps the title");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      await waitReservationPendingBadge(page, cierre.id, "Cierre");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "pending");
      await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
      await waitSaved(page, 20_000);
      const readerAfterUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterUndo.includes("[!pending]"), false);
      assert.equal(readerAfterUndo.includes("Resumen"), false);
      assert.equal(readerAfterUndo.includes("Humano"), false);
      assert.equal(readerAfterUndo.includes('"text":"H"'), false, "reader never sees a stray letter");

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const afterReloadInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(afterReloadInner.includes("[!pending]"), false);
      assert.equal(afterReloadInner.includes("Humano"), false);
      assert.equal(await page.locator(".doc-editor-content h1").textContent(), "Propuesta");
      assert.equal(await titleInput.inputValue(), "Propuesta");
      await owner.context.close();

      const mobile = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        touch: true,
        viewport: { width: 390, height: 844 },
      });
      const mobilePage = mobile.page;
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      const mobileResumen = await reservationBadgeCenter(mobilePage, alcance.id);
      await mobilePage.touchscreen.tap(mobileResumen.x, mobileResumen.y);
      await mobilePage.keyboard.type("Toque");
      await waitDraftBlockText(database, artifactId, alcance.id, "Toque");
      await waitSaved(mobilePage, 20_000);
      assert.equal(await mobilePage.locator(".doc-editor-content h1").textContent(), "Propuesta", "touch keeps H1");
      assert.equal(await mobilePage.locator('input[aria-label="Document title"]').inputValue(), "Propuesta");
      await waitReservationPendingBadge(mobilePage, resumen.id, "Resumen");
      await waitReservationPendingBadge(mobilePage, cierre.id, "Cierre");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");
      await mobilePage.keyboard.press(undoKey);
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      const mobileAfterUndo = await mobilePage.locator(".doc-editor-content").innerText();
      assert.equal(mobileAfterUndo.includes("[!pending]"), false, "touch undo leaves no literal marker");
      assert.equal(mobileAfterUndo.includes("Toque"), false, "touch undo leaves no stray text");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "pending");
      await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
      const readerAfterTouchUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterTouchUndo.includes("[!pending]"), false);
      assert.equal(readerAfterTouchUndo.includes("Toque"), false);
      assert.equal(readerAfterTouchUndo.includes("Alcance"), false);
      await mobilePage.reload({ waitUntil: "domcontentloaded" });
      await mobilePage.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      await waitReservationPendingBadge(mobilePage, alcance.id, "Alcance");
      assert.equal((await mobilePage.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      await mobile.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 late MCP delivery lands after undo revival, undo keeps a consumed reservation delivered, and close plus reload stay clean with DB",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Late Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Late Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Entrega",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }, { label: "Cierre" }],
        idempotencyKey: `late-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      const [resumen, alcance, cierre] = reservations;
      assert.ok(resumen !== undefined && alcance !== undefined && cierre !== undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const refused = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-refused-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Tardia antes de deshacer.\n" }],
        generation: { sessionId },
      });
      assert.notEqual(
        refused.error,
        undefined,
        `late delivery into the human-owned reservation is refused: ${JSON.stringify(refused).slice(0, 400)}`,
      );
      assert.equal(JSON.stringify(refused).includes("withdrawn"), true);

      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "pending");

      const lateDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-delivery-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega tardia MCP.\n" }],
        generation: { sessionId },
      });
      assert.equal(lateDelivery.error, undefined, JSON.stringify(lateDelivery));
      await page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Entrega tardia MCP.",
        resumen.id,
        { timeout: 20_000 },
      );
      await waitDraftBlockText(database, artifactId, resumen.id, "Entrega tardia MCP.");
      const readerAfterDelivery = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterDelivery.includes("Entrega tardia MCP."), true);
      assert.equal(readerAfterDelivery.includes("[!pending]"), false);
      assert.equal(readerAfterDelivery.includes("Humano"), false);

      const alcanceCenter = await reservationBadgeCenter(page, alcance.id);
      await page.mouse.click(alcanceCenter.x, alcanceCenter.y);
      await page.keyboard.type("Alcance humano");
      await waitDraftBlockText(database, artifactId, alcance.id, "Alcance humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "withdrawn");
      const consumedDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `consumed-delivery-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: cierre.id }, markdown: "Cierre consumido.\n" }],
        generation: { sessionId },
      });
      assert.equal(consumedDelivery.error, undefined, JSON.stringify(consumedDelivery));
      await waitDraftBlockText(database, artifactId, cierre.id, "Cierre consumido.");
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, cierre.id, "completed");
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, alcance.id, "Alcance");
      assert.equal(
        await page.evaluate(
          (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent,
          cierre.id,
        ),
        "Cierre consumido.",
        "undo never overwrites a consumed reservation",
      );
      assert.equal(
        await page.evaluate(
          (id) =>
            document
              .querySelector(`.doc-editor-content [data-node-id="${id}"]`)
              ?.getAttribute("data-reservation-state"),
          cierre.id,
        ),
        null,
        "consumed reservation is not decorated as pending",
      );
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, alcance.id, "pending");
      await waitDraftBlockText(database, artifactId, alcance.id, "[!pending] Alcance");
      await waitDraftBlockText(database, artifactId, cierre.id, "Cierre consumido.");
      assert.equal((await page.locator(".doc-editor-content").innerText()).includes("[!pending]"), false);
      const readerAfterUndo = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerAfterUndo.includes("Cierre consumido."), true);
      assert.equal(readerAfterUndo.includes("Alcance humano"), false);
      assert.equal(readerAfterUndo.includes("[!pending]"), false);

      const closing = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `late-close-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: alcance.id }, markdown: "Alcance final.\n" }],
        generation: { sessionId, close: true },
      });
      assert.equal(closing.error, undefined, JSON.stringify(closing));
      await waitLiveGenerationStatus(apiUrl, ownerCookie, artifactId, "completed");
      await page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Alcance final.",
        alcance.id,
        { timeout: 20_000 },
      );
      const closedInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(closedInner.includes("[!pending]"), false);
      assert.equal(closedInner.includes("Alcance humano"), false);
      assert.equal(closedInner.includes("Entrega tardia MCP."), true);
      assert.equal(closedInner.includes("Cierre consumido."), true);
      assert.equal(closedInner.includes("Alcance final."), true);
      const closedDraft = await waitDraftBlockText(database, artifactId, alcance.id, "Alcance final.");
      assert.equal(draftBlockTextOf(closedDraft.state, resumen.id), "Entrega tardia MCP.");
      assert.equal(draftBlockTextOf(closedDraft.state, cierre.id), "Cierre consumido.");
      const readerClosed = JSON.stringify(await readerDocumentJson(apiUrl, readerCookie, artifactId));
      assert.equal(readerClosed.includes("Alcance final."), true);
      assert.equal(readerClosed.includes("Entrega tardia MCP."), true);
      assert.equal(readerClosed.includes("Cierre consumido."), true);
      assert.equal(readerClosed.includes("[!pending]"), false);
      assert.equal(readerClosed.includes("Alcance humano"), false);

      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(".doc-editor-content", { timeout: 10_000 });
      const reloadedInner = await page.locator(".doc-editor-content").innerText();
      assert.equal(reloadedInner.includes("[!pending]"), false);
      assert.equal(reloadedInner.includes("Entrega tardia MCP."), true);
      assert.equal(reloadedInner.includes("Alcance final."), true);
      assert.equal(reloadedInner.includes("Cierre consumido."), true);
      assert.equal(reloadedInner.includes("Alcance humano"), false);
      await owner.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D2 immediate MCP delivery after undo, save and closed editor reconciles the reservation without a session read",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Immediate Owner" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Inmediata",
        kind: "doc",
        outline: [{ label: "Resumen" }, { label: "Alcance" }],
        idempotencyKey: `immediate-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string; guard?: string }[];
      const resumen = reservations[0];
      const alcance = reservations[1];
      assert.ok(resumen !== undefined && alcance !== undefined);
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
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const resumenCenter = await reservationBadgeCenter(page, resumen.id);
      await page.mouse.click(resumenCenter.x, resumenCenter.y);
      await page.keyboard.type("Humano");
      await waitDraftBlockText(database, artifactId, resumen.id, "Humano");
      await waitSaved(page, 20_000);
      await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "withdrawn");
      const requestsBeforeUndo = generationRequests.length;
      await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await waitReservationPendingBadge(page, resumen.id, "Resumen");
      const restored = await waitDraftBlockText(database, artifactId, resumen.id, "[!pending] Resumen");
      await waitSaved(page, 20_000);
      assert.equal(
        generationRequests.length,
        requestsBeforeUndo,
        "no generation session read happens between undo save and delivery",
      );
      const baseSeq = restored.seq;
      await owner.context.close();
      const deliveryKey = `immediate-delivery-${randomUUID()}`;
      const ops = [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Entrega inmediata MCP.\n" }];
      const applied = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq,
        idempotencyKey: deliveryKey,
        ops,
        generation: { sessionId },
      });
      assert.equal(applied.error, undefined, JSON.stringify(applied));
      assert.equal(applied.replayed, false);
      const appliedGeneration = applied.generation as {
        progressSeq: number;
        reservations: { id: string; label?: string; state: string; guard?: string }[];
        remaining: string[];
      };
      const appliedRow = appliedGeneration.reservations.find((entry) => entry.id === resumen.id);
      assert.equal(appliedRow?.state, "completed");
      assert.equal(appliedRow?.label, "Resumen");
      if (resumen.guard !== undefined) assert.equal(appliedRow?.guard, resumen.guard);
      assert.deepEqual(appliedGeneration.remaining, [alcance.id]);
      const draft = await waitDraftBlockText(database, artifactId, resumen.id, "Entrega inmediata MCP.");
      assert.equal(draft.seq, baseSeq + 1);
      assert.equal(draftBlockTextOf(draft.state, alcance.id), "[!pending] Alcance");
      const replay = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq,
        idempotencyKey: deliveryKey,
        ops,
        generation: { sessionId },
      });
      assert.equal(replay.error, undefined, JSON.stringify(replay));
      assert.equal(replay.replayed, true);
      assert.equal((replay.generation as { progressSeq: number }).progressSeq, appliedGeneration.progressSeq);
      const afterReplay = await draftState(database, artifactId);
      assert.equal(afterReplay.seq, draft.seq);
      assert.equal(draftBlockTextOf(afterReplay.state, resumen.id), "Entrega inmediata MCP.");
      const live = await waitLiveReservationState(apiUrl, ownerCookie, artifactId, resumen.id, "completed");
      assert.equal(live.reservations?.find((entry) => entry.id === resumen.id)?.state, "completed");
      const repeated = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: draft.seq,
        idempotencyKey: `immediate-repeated-${randomUUID()}`,
        ops: [{ op: "replace_markdown", node: { nodeId: resumen.id }, markdown: "Otra entrega.\n" }],
        generation: { sessionId },
      });
      assert.notEqual(repeated.error, undefined);
      assert.equal(JSON.stringify(repeated).includes("already_delivered"), true);
      const finalDraft = await draftState(database, artifactId);
      assert.equal(finalDraft.seq, draft.seq);
      assert.equal(draftBlockTextOf(finalDraft.state, resumen.id), "Entrega inmediata MCP.");
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "E2a Enter at the start, middle and end of a delivered paragraph keeps both parts and the private note on desktop and touch, across undo, redo, reload, join and close",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
    const redoKey = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";
    try {
      const { apiUrl, uiUrl, database } = harness;
      for (const viewport of [
        { name: "desktop", width: 1440, height: 900, touch: false },
        { name: "mobile", width: 390, height: 844, touch: true },
      ] as const) {
        const ownerAccount = await seedTrustedAccount(database, { name: `E2a Split Owner ${viewport.name}` });
        const readerAccount = await seedTrustedAccount(database, { name: `E2a Split Reader ${viewport.name}` });
        const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
        const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
        const mcpToken = await earnToken({
          baseUrl: apiUrl,
          origin: uiUrl,
          cookie: ownerCookie,
          scope: "artifacts:read artifacts:write",
          resource: publicResource({ publicOrigin: uiUrl }),
        });
        const title = `E2a split ${viewport.name}`;
        const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
          title,
          kind: "doc",
          outline: [{ label: "Entregada" }, { label: "Nota humana" }],
          idempotencyKey: `e2a-split-start-${viewport.name}-${randomUUID()}`,
        });
        const artifactId = String(started.artifactId);
        const sessionId = String(started.sessionId);
        const reservations = started.reservations as { id: string; label: string }[];
        const deliveredId = reservations[0]!.id;
        const noteId = reservations[1]!.id;
        await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: 0,
          idempotencyKey: `e2a-split-deliver-${viewport.name}-${randomUUID()}`,
          ops: [{ op: "replace_markdown", node: { nodeId: deliveredId }, markdown: "Primera mitad segunda mitad\n" }],
          generation: { sessionId },
        });
        const revisionRow = await database.pool.query<{ currentRevisionId: string }>(
          `select "currentRevisionId" from "artifacts" where "id" = $1`,
          [artifactId],
        );
        const initialRevisionId = revisionRow.rows[0]?.currentRevisionId;
        assert.ok(initialRevisionId);
        const createLink = async (body: Record<string, unknown> = {}): Promise<{ token: string }> => {
          const response = await fetch(`${apiUrl}/api/artifacts/${artifactId}/links`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: uiUrl, cookie: ownerCookie },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(response.status, 201);
          return (await response.json()) as { token: string };
        };
        const liveLink = await createLink();
        const pinnedLink = await createLink({ pinnedRevisionId: initialRevisionId });
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", role) values ($1, $2, $3, 'reader')`,
          [artifactId, readerAccount.userId, ownerAccount.userId],
        );

        const editor = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          ...(viewport.touch ? { touch: true } : {}),
          viewport: { width: viewport.width, height: viewport.height },
        });
        const page = editor.page;
        let mainParagraphId = deliveredId;
        try {
          await waitReservationPendingBadge(page, noteId, "Nota humana");
          const noteCenter = await reservationBadgeCenter(page, noteId);
          if (viewport.touch) await page.touchscreen.tap(noteCenter.x, noteCenter.y);
          else await page.mouse.click(noteCenter.x, noteCenter.y);
          await page.keyboard.type("NOTA PRIVADA MISMO DOC");
          await waitDraftBlockText(database, artifactId, noteId, "NOTA PRIVADA MISMO DOC");
          await waitSaved(page, 20_000);

          const assertNoPrivateNote = async (label: string, expected: readonly string[]): Promise<void> => {
            const publicSnapshot = await waitPublicParagraphs(apiUrl, liveLink.token, expected, label);
            assert.equal(publicSnapshot.text.includes("NOTA PRIVADA MISMO DOC"), false, `${label}: snapshot note`);
            const pageResponse = await fetch(`${apiUrl}/share/${liveLink.token}`, {
              signal: AbortSignal.timeout(10_000),
            });
            assert.equal(pageResponse.status, 200);
            const pageText = await pageResponse.text();
            assert.equal(pageText.includes("NOTA PRIVADA MISMO DOC"), false, `${label}: page note`);
          };

          await assertNoPrivateNote(`${viewport.name} delivered`, [title, "Primera mitad segunda mitad"]);

          await placeCaretAt(page, deliveredId, { kind: "middle", offset: 7 });
          await page.keyboard.press("Enter");
          await waitParagraphs(page, ["Primera", " mitad segunda mitad"], 20_000);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} middle split`, [title, "Primera", " mitad segunda mitad"]);
          await page.keyboard.press(undoKey);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} keyboard undo split`, [title, "Primera mitad segunda mitad"]);
          await page.keyboard.press(redoKey);
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} keyboard redo split`, [title, "Primera", " mitad segunda mitad"]);

          const readerResponse = await fetch(`${apiUrl}/api/artifacts/${artifactId}/document?tabId=main`, {
            headers: { cookie: readerCookie },
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(readerResponse.status, 200);
          const readerText = await readerResponse.text();
          assert.equal(readerText.includes("Primera"), true, `${viewport.name}: reader keeps first part`);
          assert.equal(readerText.includes(" mitad segunda mitad"), true, `${viewport.name}: reader keeps second part`);
          assert.equal(readerText.includes("NOTA PRIVADA MISMO DOC"), true, `${viewport.name}: reader keeps note`);

          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await waitParagraphs(page, ["Primera", " mitad segunda mitad"], 20_000);
          await assertNoPrivateNote(`${viewport.name} after reload`, [title, "Primera", " mitad segunda mitad"]);
          const splitRows = await draftState(database, artifactId);
          const rightPart = splitRows.state.doc.content.find(
            (node) =>
              node.type === "paragraph" &&
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
                " mitad segunda mitad",
          );
          assert.ok(rightPart);
          await placeCaretAt(page, rightPart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} public join after reload`, [
            title,
            "Primera mitad segunda mitad",
          ]);

          await placeCaretAt(page, deliveredId, { kind: "start" });
          await page.keyboard.press("Enter");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split`, [title, "Primera mitad segunda mitad"]);
          const startRows = await draftState(database, artifactId);
          const startParagraphs = startRows.state.doc.content.filter((node) => node.type === "paragraph") as {
            attrs: { nodeId: string };
            content: { type?: string; text?: string }[];
          }[];
          const fullStart = startParagraphs.find(
            (node) =>
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
              "Primera mitad segunda mitad",
          );
          const emptyStart = startParagraphs.find(
            (node) =>
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") === "",
          );
          assert.ok(fullStart);
          assert.ok(emptyStart);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.type("NUEVO ARRIBA");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "NUEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split typed above`, [title, "Primera mitad segunda mitad"]);
          const typedAbovePage = await fetch(`${apiUrl}/share/${liveLink.token}`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(typedAbovePage.status, 200);
          assert.equal(
            (await typedAbovePage.text()).includes("NUEVO ARRIBA"),
            false,
            `${viewport.name}: typed above stays out of the live page`,
          );
          await page.keyboard.press(undoKey);
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split undo typing above`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await page.keyboard.press(redoKey);
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "NUEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split redo typing above`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
          await page.waitForFunction(
            () =>
              document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
              document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
            null,
            { timeout: 20_000 },
          );
          await assertNoPrivateNote(`${viewport.name} start split typed above reload`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Delete");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "UEVO ARRIBA");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split new line Delete`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, emptyStart.attrs.nodeId, { kind: "end" });
          for (let index = 0; index < "UEVO ARRIBA".length; index += 1) await page.keyboard.press("Backspace");
          await waitDraftBlockText(database, artifactId, emptyStart.attrs.nodeId, "");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start split new line Backspace`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          await placeCaretAt(page, fullStart.attrs.nodeId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} start join`, [title, "Primera mitad segunda mitad"]);
          const joinedRows = await draftState(database, artifactId);
          const joinedParagraph = joinedRows.state.doc.content.find(
            (node) =>
              node.type === "paragraph" &&
              (node.content ?? []).map((child) => (child.type === "text" ? (child.text ?? "") : "")).join("") ===
                "Primera mitad segunda mitad",
          );
          assert.ok(joinedParagraph);
          mainParagraphId = joinedParagraph.attrs.nodeId;

          await placeCaretAt(page, mainParagraphId, { kind: "end" });
          await page.keyboard.press("Enter");
          await waitSaved(page, 20_000);
          await page.keyboard.type("NUEVO INDEPENDIENTE");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} end split with new block`, [
            title,
            "Primera mitad segunda mitad",
          ]);
          const newBlockRow = await draftState(database, artifactId);
          const newParagraph = newBlockRow.state.doc.content.find(
            (node) => node.type === "paragraph" && JSON.stringify(node).includes("NUEVO INDEPENDIENTE"),
          );
          assert.ok(newParagraph);
          const newBlockId = newParagraph.attrs.nodeId;
          await placeCaretAt(page, newBlockId, { kind: "start" });
          await page.keyboard.press("Backspace");
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} mixed join hides both`, [title]);
          await page.getByRole("button", { name: "Undo", exact: true }).click();
          await waitSaved(page, 20_000);
          await assertNoPrivateNote(`${viewport.name} undo mixed join`, [title, "Primera mitad segunda mitad"]);

          const pinnedResponse = await fetch(`${apiUrl}/share/${pinnedLink.token}`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(pinnedResponse.status, 200);
          const pinnedText = await pinnedResponse.text();
          assert.equal(pinnedText.includes(title), true, `${viewport.name}: pin keeps title`);
          assert.equal(pinnedText.includes("NOTA PRIVADA MISMO DOC"), false, `${viewport.name}: pin hides note`);
          assert.equal(pinnedText.includes("NUEVO INDEPENDIENTE"), false, `${viewport.name}: pin hides new block`);

          const closed = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
            artifactId,
            idempotencyKey: `e2a-split-close-${viewport.name}-${randomUUID()}`,
            mutation: { kind: "complete" },
          });
          assert.equal(closed.status, "completed");
          await assertNoPrivateNote(`${viewport.name} after close`, [title, "Primera mitad segunda mitad"]);
          const fragmentResponse = await fetch(`${apiUrl}/api/share/${liveLink.token}/generation/fragment`, {
            signal: AbortSignal.timeout(10_000),
          });
          assert.equal(fragmentResponse.status, 200);
          const fragmentText = await fragmentResponse.text();
          assert.equal(fragmentText.includes("NOTA PRIVADA MISMO DOC"), false, `${viewport.name}: fragment note`);
          assert.equal(fragmentText.includes("NUEVO INDEPENDIENTE"), false, `${viewport.name}: fragment new`);
        } finally {
          await editor.context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
