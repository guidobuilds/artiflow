import assert from "node:assert/strict";
import { test } from "node:test";

import {
  artifactControlsOf,
  type ArtifactControlName,
  type ArtifactControlsInput,
  type ArtifactEntry,
  type ArtifactPhase,
  type ControlState,
} from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { ArtifactKind } from "@artiflow/domain/kinds";

const ROLES: readonly ArtifactAccess[] = ["owner", "editor", "commenter", "reader"];
const KINDS: readonly ArtifactKind[] = ["markdown", "canvas", "html", "deck"];
const ENTRIES: readonly ArtifactEntry[] = ["app", "link", "opencode", "mcp"];
const PHASES: readonly ArtifactPhase[] = ["ready", "loading", "empty", "old-version", "compare"];
const OUTSIDE: readonly ArtifactEntry[] = ["link", "opencode", "mcp"];

const ENABLED: ControlState = { kind: "enabled" };
const ABSENT: ControlState = { kind: "absent" };
const blocked = (reason: string): ControlState => ({ kind: "blocked", reason });

const base = (patch: Partial<ArtifactControlsInput> = {}): ArtifactControlsInput => ({
  access: "owner",
  artifact: "canvas",
  entry: "app",
  phase: "ready",
  playing: false,
  agentWorking: false,
  step: null,
  fixedWidth: false,
  ...patch,
});

const controlsAt = (patch: Partial<ArtifactControlsInput>) => artifactControlsOf(base(patch));
const canEditRole = (access: ArtifactAccess) => access === "owner" || access === "editor";
const canCommentRole = (access: ArtifactAccess) => access !== "reader";
const canEdit = (input: ArtifactControlsInput) => input.entry === "app" && canEditRole(input.access);
const canComment = (input: ArtifactControlsInput) => input.entry === "app" && canCommentRole(input.access);
const editableKind = (kind: ArtifactKind) => kind === "markdown" || kind === "canvas";

const editExpected = (input: ArtifactControlsInput, allowedKind: boolean, allowPlaying: boolean): ControlState => {
  const active = canEdit(input) && allowedKind && (allowPlaying || !input.playing);
  if (!active) return ABSENT;
  if (input.phase === "loading") return blocked("Still loading");
  if (input.phase === "old-version" || input.phase === "compare") return blocked("You’re viewing an old version");
  if (input.agentWorking && input.artifact !== "canvas") return blocked("Wait for the agent to finish");
  return ENABLED;
};

const assertEveryCombo = (
  name: ArtifactControlName,
  expected: (input: ArtifactControlsInput) => ControlState,
  patch: Partial<ArtifactControlsInput> = {},
) => {
  for (const role of ROLES) {
    for (const kind of KINDS) {
      for (const entry of ENTRIES) {
        const input = base({ access: role, artifact: kind, entry, ...patch });
        assert.deepEqual(artifactControlsOf(input)[name], expected(input), `${name} for ${role}/${kind}/${entry}`);
      }
    }
  }
};

test("back is enabled only inside the app for every role, kind and entry", () => {
  assertEveryCombo("back", (input) => (input.entry === "app" ? ENABLED : ABSENT));
});

test("menu, history, comments, copyLink, reload, shortcuts and viewVersion are always enabled", () => {
  for (const name of ["menu", "history", "comments", "copyLink", "reload", "shortcuts", "viewVersion"] as const) {
    assertEveryCombo(name, () => ENABLED);
  }
});

test("people is enabled only for markdown inside the app", () => {
  assertEveryCombo("people", (input) => (input.entry === "app" && input.artifact === "markdown" ? ENABLED : ABSENT));
});

test("status is blocked while loading and enabled otherwise", () => {
  for (const phase of PHASES) {
    assertEveryCombo("status", () => (phase === "loading" ? blocked("One moment") : ENABLED), { phase });
  }
});

test("returnToCurrent is absent unless viewing an old version or comparing", () => {
  for (const phase of PHASES) {
    assertEveryCombo("returnToCurrent", () => (phase === "old-version" || phase === "compare" ? ENABLED : ABSENT), {
      phase,
    });
  }
});

test("share, rename and delete belong to the owner inside the app", () => {
  for (const name of ["share", "rename", "delete"] as const) {
    assertEveryCombo(name, (input) => (input.entry === "app" && input.access === "owner" ? ENABLED : ABSENT));
  }
});

test("signIn is enabled only for a link", () => {
  assertEveryCombo("signIn", (input) => (input.entry === "link" ? ENABLED : ABSENT));
});

test("openInApp is enabled only for opencode and mcp", () => {
  assertEveryCombo("openInApp", (input) => (input.entry === "opencode" || input.entry === "mcp" ? ENABLED : ABSENT));
});

test("play is blocked without content and enabled otherwise", () => {
  for (const phase of PHASES) {
    assertEveryCombo(
      "play",
      () => (phase === "loading" || phase === "empty" ? blocked("Nothing to show yet") : ENABLED),
      { phase },
    );
  }
});

test("export is absent for an in-app canvas and blocked for the other unsupported kinds", () => {
  assertEveryCombo("export", (input) =>
    input.artifact === "markdown"
      ? ENABLED
      : input.artifact === "canvas" && input.entry === "app" && !input.playing
        ? ABSENT
        : blocked("Not available for this type yet"),
  );
});

test("undo, redo and edit follow editable roles, kinds, playing and the edit reasons", () => {
  for (const phase of PHASES) {
    for (const playing of [false, true]) {
      for (const agentWorking of [false, true]) {
        for (const name of ["undo", "redo", "edit"] as const) {
          assertEveryCombo(name, (input) => editExpected(input, editableKind(input.artifact), false), {
            phase,
            playing,
            agentWorking,
          });
        }
      }
    }
  }
});

test("retryPublish is present only for editable markdown and canvas in ready or empty", () => {
  for (const phase of PHASES) {
    assertEveryCombo(
      "retryPublish",
      (input) =>
        canEdit(input) && editableKind(input.artifact) && (phase === "ready" || phase === "empty") ? ENABLED : ABSENT,
      { phase },
    );
  }
});

test("select and pan exist only on a canvas that is not playing", () => {
  for (const playing of [false, true]) {
    for (const name of ["select", "pan"] as const) {
      assertEveryCombo(name, (input) => (input.artifact === "canvas" && !playing ? ENABLED : ABSENT), { playing });
    }
  }
});

test("suggestions exist inside the app for markdown while not playing", () => {
  for (const playing of [false, true]) {
    assertEveryCombo(
      "suggestions",
      (input) => (input.entry === "app" && input.artifact === "markdown" && !playing ? ENABLED : ABSENT),
      { playing },
    );
  }
});

test("decideSuggestion belongs to editable roles for markdown inside the app", () => {
  assertEveryCombo("decideSuggestion", (input) => (canEdit(input) && input.artifact === "markdown" ? ENABLED : ABSENT));
});

test("comment follows comment roles, entries and the phase reasons", () => {
  for (const phase of PHASES) {
    assertEveryCombo(
      "comment",
      (input) => {
        if (!canComment(input)) return ABSENT;
        if (phase === "loading" || phase === "empty") return blocked("There’s nothing to comment on yet");
        if (phase === "old-version" || phase === "compare") return blocked("Go back to the current version to comment");
        return ENABLED;
      },
      { phase },
    );
  }
});

test("reply and resolve belong to owners, editors and commenters inside the app", () => {
  for (const name of ["reply", "resolve"] as const) {
    assertEveryCombo(name, (input) => (canComment(input) ? ENABLED : ABSENT));
  }
});

test("restoreVersion belongs to editable roles inside the app and is absent for a page", () => {
  assertEveryCombo("restoreVersion", (input) =>
    input.artifact === "html" ? ABSENT : canEdit(input) ? ENABLED : ABSENT,
  );
});

test("compareVersions exists only for canvas and deck", () => {
  assertEveryCombo("compareVersions", (input) =>
    input.artifact === "canvas" || input.artifact === "deck" ? ENABLED : ABSENT,
  );
});

test("navigator is absent for html, while playing and while loading", () => {
  for (const phase of PHASES) {
    for (const playing of [false, true]) {
      assertEveryCombo(
        "navigator",
        (input) => (input.artifact !== "html" && !playing && phase !== "loading" ? ENABLED : ABSENT),
        { phase, playing },
      );
    }
  }
});

test("addPage belongs to editable roles for markdown and canvas", () => {
  assertEveryCombo("addPage", (input) => (canEdit(input) && editableKind(input.artifact) ? ENABLED : ABSENT));
});

test("arrange belongs to editable roles for canvas and follows the edit reasons", () => {
  for (const phase of PHASES) {
    for (const agentWorking of [false, true]) {
      assertEveryCombo("arrange", (input) => editExpected(input, input.artifact === "canvas", true), {
        phase,
        agentWorking,
      });
    }
  }
});

test("download exists only for canvas", () => {
  assertEveryCombo("download", (input) => (input.artifact === "canvas" ? ENABLED : ABSENT));
});

test("zoom is absent while playing and while loading", () => {
  for (const phase of PHASES) {
    for (const playing of [false, true]) {
      assertEveryCombo("zoom", () => (!playing && phase !== "loading" ? ENABLED : ABSENT), { phase, playing });
    }
  }
});

test("previous and next follow deck and playing canvas, step limits and reasons", () => {
  for (const playing of [false, true]) {
    for (const step of [null, { index: 1, total: 3 }]) {
      assertEveryCombo(
        "previous",
        (input) =>
          (input.artifact === "deck" || (input.artifact === "canvas" && playing)) && step !== null
            ? step.index <= 0
              ? blocked("This is the first one")
              : ENABLED
            : ABSENT,
        { playing, step },
      );
      assertEveryCombo(
        "next",
        (input) =>
          (input.artifact === "deck" || (input.artifact === "canvas" && playing)) && step !== null
            ? step.index >= step.total - 1
              ? blocked("This is the last one")
              : ENABLED
            : ABSENT,
        { playing, step },
      );
    }
  }
  for (const role of ROLES) {
    for (const entry of ENTRIES) {
      assert.deepEqual(
        controlsAt({ access: role, entry, artifact: "deck", step: { index: 0, total: 2 } }).previous,
        blocked("This is the first one"),
      );
      assert.deepEqual(
        controlsAt({ access: role, entry, artifact: "deck", step: { index: 1, total: 2 } }).next,
        blocked("This is the last one"),
      );
      assert.deepEqual(controlsAt({ access: role, entry, artifact: "deck", step: null }).previous, ABSENT);
      assert.deepEqual(
        controlsAt({ access: role, entry, artifact: "deck", step: { index: 0, total: 0 } }).next,
        ABSENT,
      );
      assert.deepEqual(
        controlsAt({ access: role, entry, artifact: "canvas", playing: false, step: { index: 1, total: 3 } }).next,
        ABSENT,
      );
      assert.deepEqual(
        controlsAt({ access: role, entry, artifact: "canvas", playing: true, step: { index: 1, total: 3 } }).next,
        ENABLED,
      );
    }
  }
});

test("restart exists only for playing canvas and carries the content reason", () => {
  for (const phase of PHASES) {
    for (const playing of [false, true]) {
      assertEveryCombo(
        "restart",
        (input) =>
          input.artifact === "canvas" && playing
            ? phase === "loading" || phase === "empty"
              ? blocked("Nothing to show yet")
              : ENABLED
            : ABSENT,
        { phase, playing },
      );
    }
  }
});

test("reloadPage exists only for html and carries the content reason", () => {
  for (const phase of PHASES) {
    assertEveryCombo(
      "reloadPage",
      (input) =>
        input.artifact === "html"
          ? phase === "loading" || phase === "empty"
            ? blocked("Nothing to show yet")
            : ENABLED
          : ABSENT,
      { phase },
    );
  }
});

test("width exists only for playing canvas and blocks fixed widths", () => {
  for (const playing of [false, true]) {
    for (const fixedWidth of [false, true]) {
      assertEveryCombo(
        "width",
        (input) =>
          input.artifact === "canvas" && playing
            ? fixedWidth
              ? blocked("This screen has a fixed width")
              : ENABLED
            : ABSENT,
        { playing, fixedWidth },
      );
    }
  }
});

test("fullScreen exists while playing and never for markdown", () => {
  for (const playing of [false, true]) {
    assertEveryCombo("fullScreen", (input) => (playing && input.artifact !== "markdown" ? ENABLED : ABSENT), {
      playing,
    });
  }
});

test("interact exists only for canvas while not playing", () => {
  for (const playing of [false, true]) {
    assertEveryCombo("interact", (input) => (input.artifact === "canvas" && !playing ? ENABLED : ABSENT), { playing });
  }
});

test("outside the app no edit, comment or manage control exists for any role", () => {
  const forbidden: readonly ArtifactControlName[] = [
    "share",
    "rename",
    "delete",
    "undo",
    "redo",
    "edit",
    "suggestions",
    "decideSuggestion",
    "comment",
    "reply",
    "resolve",
    "retryPublish",
    "restoreVersion",
    "addPage",
    "arrange",
  ];
  for (const entry of OUTSIDE) {
    for (const role of ROLES) {
      for (const kind of KINDS) {
        for (const phase of PHASES) {
          const controls = controlsAt({ access: role, artifact: kind, entry, phase });
          for (const name of forbidden) {
            assert.deepEqual(controls[name], ABSENT, `${name} must be absent for ${role}/${kind}/${entry}/${phase}`);
          }
        }
      }
    }
  }
});

test("the controls record has exactly the approved keys", () => {
  const keys = Object.keys(controlsAt({})).sort();
  assert.deepEqual(
    keys,
    [
      "addPage",
      "arrange",
      "back",
      "comment",
      "comments",
      "compareVersions",
      "copyLink",
      "decideSuggestion",
      "delete",
      "download",
      "edit",
      "export",
      "fullScreen",
      "history",
      "interact",
      "menu",
      "navigator",
      "next",
      "openInApp",
      "pan",
      "people",
      "play",
      "previous",
      "reload",
      "reloadPage",
      "rename",
      "reply",
      "resolve",
      "restart",
      "restoreVersion",
      "retryPublish",
      "returnToCurrent",
      "select",
      "share",
      "shortcuts",
      "signIn",
      "status",
      "suggestions",
      "undo",
      "viewVersion",
      "width",
      "zoom",
      "redo",
    ].sort(),
  );
});
