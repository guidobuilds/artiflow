import assert from "node:assert/strict";
import { test } from "node:test";

import type { ManageResult, PublicLinkRow, RevealedLink, ShareGrant } from "../apps/dashboard/src/lib/auth-client.ts";
import { SHARE_TEXT } from "../apps/dashboard/src/share/share-model.ts";
import {
  resultIsUnknown,
  settleCreate,
  settleInvite,
  settleRemove,
  settleRenew,
  settleRole,
  settleSave,
  settleTurnOff,
  snapshotRefusal,
} from "../apps/dashboard/src/share/share-requests.ts";

const ok = <T>(value: T): ManageResult<T> => ({ ok: true, value });
const refuse = (code: string, signInRequired = false): ManageResult<never> => ({
  ok: false,
  error: signInRequired ? "Sign in again." : `refused ${code}`,
  code,
  signInRequired,
});
const link = (id: string, patch: Partial<PublicLinkRow> = {}): PublicLinkRow => ({
  id,
  createdLabel: "2026-10-19",
  revokedLabel: null,
  name: null,
  tabs: ["main"],
  downloads: false,
  showComments: false,
  showGeneration: true,
  pinnedRevisionId: null,
  pinnedRevisions: null,
  pinnedRevisionNumber: null,
  pinnedTitle: null,
  ...patch,
});
const grant = (id: string, patch: Partial<ShareGrant> = {}): ShareGrant => ({
  id,
  email: `${id}@example.test`,
  createdLabel: "2026-10-19",
  role: "reader",
  ...patch,
});
const reader = <T>(result: ManageResult<T>) => {
  const read = async () => {
    read.calls += 1;
    return result;
  };
  read.calls = 0;
  return read;
};
const answer = (linkId: string): RevealedLink => ({
  linkId,
  url: `https://example.test/share/${linkId}`,
  token: linkId,
  pinnedRevisionNumber: null,
});
const input = { name: null, tabs: ["main"], downloads: false, showComments: false, pinnedRevisionId: null };

test("only a lost answer or a server error leaves the result unknown", () => {
  for (const code of ["network", "timeout", "unreadable_answer", "http_500", "http_503"])
    assert.equal(resultIsUnknown(code), true, code);
  for (const code of ["not_found", "invalid_tabs", "http_409"]) assert.equal(resultIsUnknown(code), false, code);
});

test("creating a link reads the list before it reports a lost answer", async () => {
  const known = ["old"];
  const create = async () => refuse("timeout");
  const none = await settleCreate({ create, readLinks: reader(ok([link("old")])), input, known });
  assert.deepEqual(none, { kind: "failed", message: SHARE_TEXT.createFailed });
  const made = await settleCreate({ create, readLinks: reader(ok([link("old"), link("new")])), input, known });
  assert.deepEqual(made, { kind: "done", value: { linkId: "new", address: null } });
  const unsure = await settleCreate({ create, readLinks: reader(refuse("network")), input, known });
  assert.deepEqual(unsure, { kind: "failed", message: SHARE_TEXT.createUnknown });
});

test("creating a link that the server answers does not read the list", async () => {
  const readLinks = reader(ok([]));
  const done = await settleCreate({ create: async () => ok(answer("new")), readLinks, input, known: [] });
  assert.deepEqual(done, { kind: "done", value: { linkId: "new", address: answer("new") } });
  const gone = await settleCreate({ create: async () => refuse("revision_not_found"), readLinks, input, known: [] });
  assert.deepEqual(gone, { kind: "failed", message: SHARE_TEXT.versionGone });
  const lost = await settleCreate({ create: async () => refuse("not_found"), readLinks, input, known: [] });
  assert.deepEqual(lost, { kind: "lost" });
  assert.equal(readLinks.calls, 0);
});

test("a save is confirmed by the stored link when its answer is lost", async () => {
  const patch = { downloads: true };
  const settle = (rows: ManageResult<PublicLinkRow[]>, code = "network") =>
    settleSave({ save: async () => refuse(code), readLinks: reader(rows), linkId: "a", patch });
  const stored = link("a", { downloads: true });
  assert.deepEqual(await settle(ok([stored])), { kind: "done", value: stored });
  assert.deepEqual(await settle(ok([link("a")])), { kind: "failed", message: SHARE_TEXT.saveFailed });
  assert.deepEqual(await settle(ok([])), { kind: "gone" });
  assert.deepEqual(await settle(refuse("not_found")), { kind: "lost" });
  assert.deepEqual(await settle(ok([link("a")]), "invalid_tabs"), { kind: "failed", message: SHARE_TEXT.tabsGone });
});

test("turning off a link only claims it is off when that is true", async () => {
  const settle = (code: string, rows: ManageResult<PublicLinkRow[]>) =>
    settleTurnOff({ turnOff: async () => refuse(code), readLinks: reader(rows), linkId: "a" });
  assert.deepEqual(await settle("network", ok([link("a")])), { kind: "failed", message: SHARE_TEXT.turnOffFailed });
  assert.deepEqual(await settle("network", ok([])), { kind: "done", value: null });
  assert.deepEqual(await settle("already_revoked", ok([])), { kind: "done", value: null });
  assert.deepEqual(await settle("network", refuse("network")), {
    kind: "failed",
    message: SHARE_TEXT.turnOffUnknown,
  });
});

test("renewing finds the replacement when the new address never arrived", async () => {
  const settle = (code: string, rows: PublicLinkRow[]) =>
    settleRenew({
      renew: async () => refuse(code),
      readLinks: reader(ok(rows)),
      linkId: "a",
      known: ["a", "b"],
    });
  assert.deepEqual(await settle("timeout", [link("a"), link("b")]), {
    kind: "failed",
    message: SHARE_TEXT.renewFailed,
  });
  assert.deepEqual(await settle("timeout", [link("c"), link("b")]), {
    kind: "done",
    value: { linkId: "c", address: null },
  });
  assert.deepEqual(await settle("not_found", [link("b")]), { kind: "gone" });
});

test("an invitation with a lost answer looks for the person in the list", async () => {
  const settle = (rows: ManageResult<ShareGrant[]>, code = "network") =>
    settleInvite({ invite: async () => refuse(code), readPeople: reader(rows), email: " Nora@Example.test " });
  assert.deepEqual(await settle(ok([grant("nora")])), { kind: "done", value: grant("nora") });
  assert.deepEqual(await settle(ok([])), { kind: "failed", message: SHARE_TEXT.inviteFailed });
  assert.deepEqual(await settle(ok([]), "recipient_not_found"), {
    kind: "failed",
    message: "refused recipient_not_found",
  });
});

test("role changes and removals follow what the server has now", async () => {
  const role = (rows: ShareGrant[]) =>
    settleRole({
      change: async () => refuse("network"),
      readPeople: reader(ok(rows)),
      grantId: "nora",
      role: "editor",
    });
  assert.deepEqual(await role([grant("nora", { role: "editor" })]), { kind: "done", value: null });
  assert.deepEqual(await role([grant("nora")]), { kind: "failed", message: SHARE_TEXT.roleFailed });
  assert.deepEqual(await role([]), { kind: "gone" });
  const remove = (rows: ShareGrant[]) =>
    settleRemove({ remove: async () => refuse("http_500"), readPeople: reader(ok(rows)), grantId: "nora" });
  assert.deepEqual(await remove([]), { kind: "done", value: null });
  assert.deepEqual(await remove([grant("nora")]), { kind: "failed", message: SHARE_TEXT.removeFailed });
});

test("an expired session keeps its own message everywhere", async () => {
  const expired = async () => refuse("unauthorized", true);
  const message = { kind: "failed", message: "Sign in again." };
  const readLinks = reader(ok([link("a")]));
  assert.deepEqual(await settleCreate({ create: expired, readLinks, input, known: [] }), message);
  assert.deepEqual(await settleSave({ save: expired, readLinks, linkId: "a", patch: {} }), message);
  assert.deepEqual(await settleTurnOff({ turnOff: expired, readLinks, linkId: "a" }), message);
  assert.deepEqual(await settleRenew({ renew: expired, readLinks, linkId: "a", known: [] }), message);
});

test("a version that lacks a tab is explained before anything is created", () => {
  assert.deepEqual(snapshotRefusal("version_tab_missing", "x"), { kind: "failed", message: SHARE_TEXT.versionTabs });
  assert.deepEqual(snapshotRefusal("version_not_found", "x"), { kind: "failed", message: SHARE_TEXT.versionGone });
  assert.deepEqual(snapshotRefusal("forbidden", "x"), { kind: "lost" });
  assert.deepEqual(snapshotRefusal("timeout", "x"), { kind: "failed", message: "x" });
});
