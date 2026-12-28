import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let statusModule: Record<string, unknown>;
try {
  statusModule = await server.ssrLoadModule("/src/lib/artifact-status.ts");
} catch (error) {
  await server.close();
  throw error;
}
after(async () => {
  await server.close();
});

type StatusInput = Record<string, unknown>;
type Status = {
  state: string;
  icon: string;
  hot: boolean;
  title: string;
  text: string;
  detail?: string;
  actions: unknown[];
  opensItself: boolean;
};
const documentStatus = statusModule.documentStatus as (input: StatusInput) => Status;
const designStatus = statusModule.designStatus as (input: StatusInput) => Status;
const viewStatus = statusModule.viewStatus as (input: StatusInput) => Status;

const docBase: StatusInput = {
  role: "owner",
  loading: false,
  withdrawn: false,
  unsavedEdits: false,
  conflict: false,
  failure: null,
  offline: false,
  newerVersion: null,
  liveEditingOff: null,
  saving: false,
  oldVersion: null,
  agent: null,
};

const designBase: StatusInput = {
  role: "owner",
  loading: false,
  withdrawn: false,
  unsavedEdits: false,
  conflict: false,
  artboardConflict: false,
  failure: null,
  artboardFailure: null,
  offline: false,
  offlineRetry: true,
  liveEditingOff: null,
  saving: false,
  oldVersion: null,
  agent: null,
  decide: false,
  paused: false,
  publishFailed: false,
  publishPending: false,
};

const agent = (
  phase: { readonly kind: string; readonly label?: string | null; readonly reservationId?: string },
  canFollow = true,
) => ({ phase, following: false, canFollow });

const viewBase: StatusInput = {
  role: "owner",
  loading: false,
  offline: false,
  offlineRetry: false,
  liveEditingOff: null,
  newerText: null,
  oldVersion: null,
  agent: null,
};

test("every status row has its icon, tone, title, text and actions", () => {
  assert.deepEqual(documentStatus({ ...docBase, loading: true }), {
    state: "loading",
    icon: "refresh",
    hot: false,
    title: "Loading",
    text: "This takes a moment.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, role: "reader", oldVersion: 2 }), {
    state: "old",
    icon: "eye",
    hot: false,
    title: "Read only: this is version 2",
    text: "Go back to the current version to edit or comment.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, role: "reader" }), {
    state: "readonly",
    icon: "eye",
    hot: false,
    title: "You can view",
    text: "To comment or edit, ask the owner for another role.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, role: "commenter" }), {
    state: "readonly",
    icon: "eye",
    hot: false,
    title: "You can view and comment",
    text: "Only editors can change it.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus(docBase), {
    state: "saved",
    icon: "check",
    hot: false,
    title: "Saved and published",
    text: "Everyone with access sees this version.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, saving: true }), {
    state: "saving",
    icon: "refresh",
    hot: false,
    title: "Saving",
    text: "This takes a moment.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(designStatus({ ...designBase, publishPending: true }), {
    state: "unpublished",
    icon: "cloud",
    hot: true,
    title: "Unpublished changes",
    text: "They’ll be published automatically.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(designStatus({ ...designBase, publishFailed: true }), {
    state: "unpublished",
    icon: "cloud",
    hot: true,
    title: "Unpublished changes",
    text: "Publishing failed. Your changes are saved.",
    actions: [{ id: "retry", label: "Try again" }],
    opensItself: false,
  });
  assert.deepEqual(designStatus({ ...designBase, offline: true, offlineRetry: true }), {
    state: "offline",
    icon: "offline",
    hot: true,
    title: "You’re offline",
    text: "Changes stay on this device and are sent when the connection is back.",
    actions: [{ id: "retry", label: "Try again" }],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, offline: true }), {
    state: "offline",
    icon: "offline",
    hot: true,
    title: "You’re offline",
    text: "Changes stay on this device and are sent when the connection is back.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, failure: "default" }), {
    state: "failed",
    icon: "alert",
    hot: true,
    title: "Couldn’t save",
    text: "Your change is still here. Nothing was lost.",
    actions: [
      { id: "retry", label: "Try again" },
      { id: "reload", label: "Reload" },
    ],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, failure: "too_large" }), {
    state: "failed",
    icon: "alert",
    hot: true,
    title: "Couldn’t save",
    text: "It’s too large to save (maximum 16 MiB). Make it smaller, then try again.",
    actions: [
      { id: "retry", label: "Try again" },
      { id: "reload", label: "Reload" },
    ],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, failure: "reload_required" }), {
    state: "failed",
    icon: "alert",
    hot: true,
    title: "Couldn’t save",
    text: "The current version could not be loaded. Reload before editing again.",
    actions: [{ id: "reload", label: "Reload" }],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, failure: "restore_pending_changes" }), {
    state: "failed",
    icon: "alert",
    hot: true,
    title: "Couldn’t restore",
    text: "This document has edits that are not published yet. Restoring now would discard them, so nothing changed.",
    actions: [{ id: "reload", label: "Reload" }],
    opensItself: true,
  });
  assert.deepEqual(
    designStatus({ ...designBase, artboardFailure: { notice: "The artboard edit was not confirmed.", retry: true } }),
    {
      state: "failed",
      icon: "alert",
      hot: true,
      title: "Couldn’t save",
      text: "The artboard edit was not confirmed.",
      actions: [{ id: "retry", label: "Try again" }],
      opensItself: true,
    },
  );
  assert.deepEqual(
    designStatus({ ...designBase, artboardFailure: { notice: "The artboard edit was not confirmed.", retry: false } }),
    {
      state: "failed",
      icon: "alert",
      hot: true,
      title: "Couldn’t save",
      text: "The artboard edit was not confirmed.",
      actions: [],
      opensItself: true,
    },
  );
  assert.deepEqual(documentStatus({ ...docBase, conflict: true }), {
    state: "conflict",
    icon: "alert",
    hot: true,
    title: "Someone changed the same part",
    text: "Your edits are kept here. Copy them before you reload.",
    actions: [{ id: "reload", label: "Reload" }],
    opensItself: true,
  });
  assert.deepEqual(designStatus({ ...designBase, artboardConflict: true }), {
    state: "conflict",
    icon: "alert",
    hot: true,
    title: "Someone changed the same part",
    text: "This artboard changed on the server. Your edit was not saved and nothing was overwritten.",
    actions: [{ id: "reload", label: "Reload" }],
    opensItself: true,
  });
  assert.deepEqual(designStatus({ ...designBase, decide: true }), {
    state: "conflict",
    icon: "alert",
    hot: true,
    title: "Someone changed the same part",
    text: "Saving is paused so neither version is overwritten.",
    actions: [
      { id: "keep", label: "Keep in this tab" },
      { id: "load", label: "Load from server" },
    ],
    opensItself: true,
  });
  assert.deepEqual(designStatus({ ...designBase, paused: true }), {
    state: "conflict",
    icon: "alert",
    hot: true,
    title: "Saving is paused",
    text: "Your edits stay in this tab until you load the server version.",
    actions: [{ id: "load", label: "Load from server" }],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, newerVersion: 4 }), {
    state: "newer",
    icon: "alert",
    hot: true,
    title: "A newer version is available",
    text: "Your unsaved edits are kept here. Loading version 4 discards them.",
    actions: [{ id: "load", label: "Load version 4" }],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, withdrawn: true }), {
    state: "readonly",
    icon: "eye",
    hot: true,
    title: "You can no longer edit",
    text: "Autosave is stopped.",
    actions: [],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, withdrawn: true, unsavedEdits: true }), {
    state: "readonly",
    icon: "eye",
    hot: true,
    title: "You can no longer edit",
    text: "Autosave is stopped. Your unsaved edits are still here. Copy them before you leave.",
    actions: [],
    opensItself: true,
  });
  assert.deepEqual(documentStatus({ ...docBase, liveEditingOff: "Live collaboration is unavailable right now." }), {
    state: "conflict",
    icon: "alert",
    hot: true,
    title: "Live editing is off",
    text: "Live collaboration is unavailable right now.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, agent: agent({ kind: "working", label: null }) }), {
    state: "agent",
    icon: "spark",
    hot: true,
    title: "An agent is working",
    text: "You can keep reading. What it finishes shows up right away.",
    detail: "Agent is working",
    actions: [{ id: "follow", label: "Follow" }],
    opensItself: false,
  });
  assert.deepEqual(
    documentStatus({ ...docBase, agent: { phase: { kind: "working", label: null }, following: true, canFollow: true } })
      .actions,
    [],
  );
  assert.deepEqual(documentStatus({ ...docBase, agent: agent({ kind: "failed" }) }), {
    state: "agent-failed",
    icon: "alert",
    hot: true,
    title: "Agent could not finish",
    text: "Check what it left before you go on.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, agent: agent({ kind: "cancelled" }) }), {
    state: "agent-cancelled",
    icon: "spark",
    hot: false,
    title: "Agent stopped",
    text: "Check what it left before you go on.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(documentStatus({ ...docBase, agent: agent({ kind: "completed" }) }), {
    state: "agent-completed",
    icon: "check",
    hot: false,
    title: "Agent finished",
    text: "What it made is already here.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(viewStatus({ ...viewBase, role: "reader" }), {
    state: "readonly",
    icon: "eye",
    hot: false,
    title: "You can view",
    text: "To comment or edit, ask the owner for another role.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(viewStatus({ ...viewBase, role: "commenter" }), {
    state: "readonly",
    icon: "eye",
    hot: false,
    title: "You can view and comment",
    text: "Only editors can change it.",
    actions: [],
    opensItself: false,
  });
  assert.deepEqual(viewStatus({ ...viewBase, newerText: "A newer version is published." }), {
    state: "newer",
    icon: "alert",
    hot: true,
    title: "A newer version is available",
    text: "A newer version is published.",
    actions: [],
    opensItself: true,
  });
});

test("the order when several states apply follows the approved list", () => {
  const loading = documentStatus({ ...docBase, loading: true, withdrawn: true, conflict: true, failure: "default" });
  assert.equal(loading.title, "Loading");
  const withdrawn = documentStatus({
    ...docBase,
    withdrawn: true,
    conflict: true,
    failure: "default",
    offline: true,
  });
  assert.equal(withdrawn.title, "You can no longer edit");
  const conflict = documentStatus({ ...docBase, conflict: true, failure: "default", offline: true, newerVersion: 2 });
  assert.equal(conflict.title, "Someone changed the same part");
  const failure = documentStatus({ ...docBase, failure: "default", offline: true, newerVersion: 2 });
  assert.equal(failure.title, "Couldn’t save");
  const offline = documentStatus({ ...docBase, offline: true, newerVersion: 2, liveEditingOff: "off", saving: true });
  assert.equal(offline.title, "You’re offline");
  const newer = documentStatus({ ...docBase, newerVersion: 2, liveEditingOff: "off", saving: true, oldVersion: 1 });
  assert.equal(newer.title, "A newer version is available");
  const liveOff = documentStatus({ ...docBase, liveEditingOff: "off", saving: true, oldVersion: 1 });
  assert.equal(liveOff.title, "Live editing is off");
  const saving = documentStatus({
    ...docBase,
    saving: true,
    oldVersion: 1,
    agent: agent({ kind: "working", label: null }),
  });
  assert.equal(saving.title, "Saving");
  const old = documentStatus({ ...docBase, oldVersion: 1, agent: agent({ kind: "working", label: null }) });
  assert.equal(old.title, "Read only: this is version 1");
  const agentOrder = documentStatus({ ...docBase, agent: agent({ kind: "working", label: null }), role: "reader" });
  assert.equal(agentOrder.title, "An agent is working");
  const reader = documentStatus({ ...docBase, role: "reader" });
  assert.equal(reader.title, "You can view");
  const designOffline = designStatus({
    ...designBase,
    decide: true,
    offline: true,
    publishFailed: true,
    publishPending: true,
  });
  assert.equal(designOffline.title, "Someone changed the same part");
  const designPaused = designStatus({ ...designBase, paused: true, offline: true });
  assert.equal(designPaused.title, "Saving is paused");
  const designPublish = designStatus({ ...designBase, publishFailed: true, publishPending: true });
  assert.equal(designPublish.text, "Publishing failed. Your changes are saved.");
  const designAgent = designStatus({
    ...designBase,
    agent: agent({ kind: "working", label: null }, false),
    publishFailed: true,
    role: "reader",
  });
  assert.equal(designAgent.title, "An agent is working");
  const designReader = designStatus({ ...designBase, role: "reader" });
  assert.equal(designReader.title, "You can view");
  const viewOffline = viewStatus({ ...viewBase, offline: true, newerText: "new", oldVersion: 1 });
  assert.equal(viewOffline.title, "You’re offline");
  const viewNewer = viewStatus({
    ...viewBase,
    newerText: "new",
    oldVersion: 1,
    agent: agent({ kind: "working", label: null }),
  });
  assert.equal(viewNewer.title, "A newer version is available");
  const viewOld = viewStatus({ ...viewBase, oldVersion: 1, agent: agent({ kind: "working", label: null }) });
  assert.equal(viewOld.title, "Read only: this is version 1");
  const viewAgent = viewStatus({ ...viewBase, agent: agent({ kind: "working", label: null }), role: "reader" });
  assert.equal(viewAgent.title, "An agent is working");
});

test("only conflict cases, save failures, editing withdrawn and newer versions open themselves", () => {
  const opening = [
    documentStatus({ ...docBase, withdrawn: true }),
    documentStatus({ ...docBase, conflict: true }),
    documentStatus({ ...docBase, failure: "default" }),
    documentStatus({ ...docBase, failure: "too_large" }),
    documentStatus({ ...docBase, failure: "reload_required" }),
    documentStatus({ ...docBase, failure: "restore_pending_changes" }),
    documentStatus({ ...docBase, newerVersion: 3 }),
    designStatus({ ...designBase, conflict: true }),
    designStatus({ ...designBase, artboardConflict: true }),
    designStatus({ ...designBase, decide: true }),
    designStatus({ ...designBase, paused: true }),
    designStatus({ ...designBase, failure: "default" }),
    designStatus({ ...designBase, artboardFailure: { notice: "notice", retry: true } }),
    viewStatus({ ...viewBase, newerText: "newer" }),
  ];
  for (const status of opening) assert.equal(status.opensItself, true, `${status.title} opens itself`);
  const quiet = [
    documentStatus({ ...docBase, loading: true }),
    documentStatus({ ...docBase, offline: true }),
    documentStatus({ ...docBase, saving: true }),
    documentStatus({ ...docBase, oldVersion: 1 }),
    documentStatus({ ...docBase, agent: agent({ kind: "working", label: null }) }),
    documentStatus({ ...docBase, agent: agent({ kind: "failed" }) }),
    documentStatus({ ...docBase, agent: agent({ kind: "cancelled" }) }),
    documentStatus({ ...docBase, agent: agent({ kind: "completed" }) }),
    documentStatus({ ...docBase, liveEditingOff: "off" }),
    documentStatus({ ...docBase, role: "reader" }),
    documentStatus({ ...docBase, role: "commenter" }),
    documentStatus(docBase),
    designStatus({ ...designBase, offline: true, offlineRetry: true }),
    designStatus({ ...designBase, publishFailed: true }),
    designStatus({ ...designBase, publishPending: true }),
    designStatus({ ...designBase, saving: true }),
    designStatus({ ...designBase, oldVersion: 1 }),
    designStatus({ ...designBase, agent: agent({ kind: "working", label: null }) }),
    designStatus({ ...designBase, role: "reader" }),
    designStatus({ ...designBase, role: "commenter" }),
    designStatus(designBase),
    viewStatus({ ...viewBase, offline: true }),
    viewStatus({ ...viewBase, oldVersion: 1 }),
    viewStatus({ ...viewBase, agent: agent({ kind: "working", label: null }) }),
    viewStatus(viewBase),
  ];
  for (const status of quiet) assert.equal(status.opensItself, false, `${status.title} stays closed`);
});

test("agent work phases carry the old pill wording as detail and outcomes sit after publishing and before roles", () => {
  const docWriting = documentStatus({
    ...docBase,
    agent: agent({ kind: "writing", label: "Introduction", reservationId: "r1" }),
  });
  assert.deepEqual(docWriting, {
    state: "agent",
    icon: "spark",
    hot: true,
    title: "An agent is working",
    text: "You can keep reading. What it finishes shows up right away.",
    detail: "Agent is writing Introduction",
    actions: [{ id: "follow", label: "Follow" }],
    opensItself: false,
  });
  const designWriting = designStatus({
    ...designBase,
    agent: {
      phase: { kind: "writing", label: "Introduction", reservationId: "r1" },
      following: false,
      canFollow: true,
      medium: "canvas",
    },
  });
  assert.equal(designWriting.detail, "Agent is designing Introduction");
  assert.equal(documentStatus({ ...docBase, agent: agent({ kind: "preparing" }) }).detail, "Agent is preparing…");
  assert.equal(documentStatus({ ...docBase, agent: agent({ kind: "waiting" }) }).detail, "Agent is waiting");
  assert.equal(
    documentStatus({ ...docBase, agent: agent({ kind: "working", label: "Intro" }) }).detail,
    "Agent is working: Intro",
  );
  assert.equal(
    documentStatus({ ...docBase, agent: agent({ kind: "writing", label: "", reservationId: "r" }) }).detail,
    "Agent is writing",
  );
  for (const kind of ["failed", "cancelled", "completed"] as const) {
    const document = documentStatus({ ...docBase, agent: agent({ kind }) });
    const design = designStatus({ ...designBase, agent: agent({ kind }) });
    assert.equal(document.title, design.title);
    assert.equal(document.text, design.text);
    assert.equal(document.opensItself, false);
  }
  assert.equal(
    designStatus({ ...designBase, publishPending: true, agent: agent({ kind: "completed" }) }).title,
    "Unpublished changes",
    "publish pending comes before the agent outcome",
  );
  assert.equal(
    designStatus({ ...designBase, publishFailed: true, agent: agent({ kind: "failed" }) }).text,
    "Publishing failed. Your changes are saved.",
    "publish failed comes before the agent outcome",
  );
  assert.equal(
    designStatus({ ...designBase, agent: agent({ kind: "working", label: null }), publishFailed: true }).title,
    "An agent is working",
    "working stays before publishing",
  );
  assert.equal(
    designStatus({ ...designBase, role: "reader", agent: agent({ kind: "failed" }) }).title,
    "Agent could not finish",
    "the agent outcome comes before the reader status",
  );
  assert.equal(
    documentStatus({ ...docBase, role: "commenter", agent: agent({ kind: "completed" }) }).title,
    "Agent finished",
    "the agent outcome comes before the commenter status",
  );
  assert.equal(
    documentStatus({ ...docBase, oldVersion: 1, agent: agent({ kind: "working", label: null }) }).title,
    "Read only: this is version 1",
  );
});
