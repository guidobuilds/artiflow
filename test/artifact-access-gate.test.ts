import assert from "node:assert/strict";
import { test } from "node:test";

import {
  accessGateView,
  type GateDetail,
  type GateProbe,
  type GateSession,
} from "../apps/dashboard/src/access/access-decision.ts";

const SESSIONS: readonly GateSession[] = ["pending", "signed-out", "signed-in", "failed"];
const DETAILS: readonly GateDetail[] = [
  { kind: "pending" },
  { kind: "ok" },
  { kind: "failed", code: "not_found" },
  { kind: "failed", code: "forbidden" },
  { kind: "failed", code: "unauthorized" },
  { kind: "failed", code: "network" },
  { kind: "failed", code: "http_500" },
  { kind: "failed", code: "revision_not_found" },
  { kind: "failed", code: "artifact_unavailable" },
];
const PROBES: readonly GateProbe[] = [
  { kind: "none" },
  { kind: "pending" },
  { kind: "answered", access: "allowed" },
  { kind: "answered", access: "denied" },
  { kind: "answered", access: "missing" },
  { kind: "failed", code: "network" },
  { kind: "failed", code: "http_500" },
];

test("the view decision keeps opened children mounted and hidden only behind a screen", () => {
  for (const session of SESSIONS) {
    for (const detail of DETAILS) {
      for (const probe of PROBES) {
        for (const opened of [false, true]) {
          const view = accessGateView({ session, detail, probe, opened });
          const label = `${session} ${detail.kind}${detail.kind === "failed" ? `:${detail.code}` : ""} ${probe.kind}${probe.kind === "answered" ? `:${probe.access}` : probe.kind === "failed" ? `:${probe.code}` : ""} opened=${opened}`;
          if (opened) assert.equal(view.children, "mounted", label);
          else if (view.children === "absent") assert.equal(view.hidden, false, label);
          if (view.hidden) assert.notEqual(view.screen, null, label);
          if (view.screen !== null && opened) assert.equal(view.hidden, true, label);
          if (view.screen !== null && !opened) {
            assert.equal(view.children, "absent", label);
            assert.equal(view.focusTitle, false, label);
          }
          if (view.busy) {
            assert.equal(view.children, "absent", label);
            assert.equal(view.screen, null, label);
          }
          if (opened && view.screen !== null) assert.equal(view.focusTitle, true, label);
        }
      }
    }
  }
});

test("the closed and open tables name every refusal", () => {
  const view = (session: GateSession, detail: GateDetail, probe: GateProbe = { kind: "none" }, opened = false) =>
    accessGateView({ session, detail, probe, opened });

  assert.deepEqual(view("signed-out", { kind: "pending" }), {
    children: "absent",
    hidden: false,
    screen: "login",
    busy: false,
    focusTitle: false,
  });
  assert.deepEqual(view("signed-out", { kind: "pending" }, { kind: "none" }, true), {
    children: "mounted",
    hidden: true,
    screen: "expired",
    busy: false,
    focusTitle: true,
  });
  assert.equal(view("signed-out", { kind: "ok" }, { kind: "none" }, true).screen, "expired");
  assert.equal(view("failed", { kind: "pending" }).screen, "server");
  assert.equal(
    accessGateView({
      session: "failed",
      detail: { kind: "pending" },
      probe: { kind: "none" },
      opened: false,
      online: false,
    }).screen,
    "net",
  );
  assert.deepEqual(view("failed", { kind: "pending" }, { kind: "none" }, true), {
    children: "mounted",
    hidden: false,
    screen: null,
    busy: false,
    focusTitle: false,
  });
  assert.equal(view("signed-in", { kind: "pending" }).busy, true);
  assert.equal(view("signed-in", { kind: "pending" }, { kind: "none" }, true).busy, false);
  assert.equal(view("signed-in", { kind: "ok" }).children, "mounted");
  assert.equal(view("signed-in", { kind: "ok" }).hidden, false);
  assert.equal(view("signed-in", { kind: "failed", code: "unauthorized" }).screen, "login");
  assert.equal(view("signed-in", { kind: "failed", code: "network" }).screen, "net");
  assert.equal(view("signed-in", { kind: "failed", code: "http_500" }).screen, "server");
  assert.equal(view("signed-in", { kind: "failed", code: "artifact_unavailable" }).screen, "server");
  assert.equal(view("signed-in", { kind: "failed", code: "revision_not_found" }).screen, "version");
  assert.equal(view("signed-in", { kind: "failed", code: "not_found" }).busy, true);
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "denied" }).screen,
    "denied",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "missing" }).screen,
    "missing",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "allowed" }).screen,
    "server",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "denied" }, true).screen,
    "removed",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "missing" }, true).screen,
    "missing",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "allowed" }, true).screen,
    null,
  );
  assert.equal(view("signed-in", { kind: "failed", code: "not_found" }, { kind: "pending" }, true).hidden, false);
});

test("an open view keeps its identity through session loss, access loss, return and network failure", () => {
  const opened = true;
  const step = (session: GateSession, detail: GateDetail, probe: GateProbe = { kind: "none" }) =>
    accessGateView({ session, detail, probe, opened });

  const states = [
    step("signed-in", { kind: "ok" }),
    step("signed-in", { kind: "failed", code: "unauthorized" }),
    step("signed-out", { kind: "failed", code: "unauthorized" }),
    step("signed-in", { kind: "failed", code: "unauthorized" }),
    step("signed-in", { kind: "ok" }),
    step("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "denied" }),
    step("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "allowed" }),
    step("signed-in", { kind: "ok" }),
    step("signed-in", { kind: "failed", code: "network" }),
    step("signed-in", { kind: "failed", code: "http_500" }),
    step("signed-out", { kind: "ok" }),
    step("signed-in", { kind: "ok" }),
  ];
  for (const state of states) assert.equal(state.children, "mounted");
  assert.deepEqual(
    states.map((state) => [state.hidden, state.screen]),
    [
      [false, null],
      [true, "expired"],
      [true, "expired"],
      [true, "expired"],
      [false, null],
      [true, "removed"],
      [false, null],
      [false, null],
      [false, null],
      [false, null],
      [true, "expired"],
      [false, null],
    ],
  );
});

test("offline closes pending and failed reads as net and keeps an open view", () => {
  const view = (session: GateSession, detail: GateDetail, probe: GateProbe = { kind: "none" }, opened = false) =>
    accessGateView({ session, detail, probe, opened, online: false });

  for (const session of ["pending", "failed"] as const) {
    assert.deepEqual(view(session, { kind: "pending" }), {
      children: "absent",
      hidden: false,
      screen: "net",
      busy: false,
      focusTitle: false,
    });
    assert.deepEqual(view(session, { kind: "pending" }, { kind: "none" }, true), {
      children: "mounted",
      hidden: false,
      screen: null,
      busy: false,
      focusTitle: false,
    });
  }
  for (const detail of [
    { kind: "pending" } as const,
    { kind: "failed", code: "http_500" } as const,
    { kind: "failed", code: "not_found" } as const,
  ]) {
    assert.equal(view("signed-in", detail).screen, "net");
    assert.equal(view("signed-in", detail).busy, false);
  }
  for (const detail of [
    { kind: "pending" } as const,
    { kind: "failed", code: "http_500" } as const,
    { kind: "failed", code: "network" } as const,
  ]) {
    assert.deepEqual(view("signed-in", detail, { kind: "none" }, true), {
      children: "mounted",
      hidden: false,
      screen: null,
      busy: false,
      focusTitle: false,
    });
  }
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "denied" }, true).screen,
    "removed",
  );
  assert.equal(view("signed-out", { kind: "pending" }).screen, "login");
  assert.equal(view("signed-in", { kind: "ok" }).screen, null);
  assert.deepEqual(view("signed-in", { kind: "ok" }), {
    children: "mounted",
    hidden: false,
    screen: null,
    busy: false,
    focusTitle: false,
  });
  assert.equal(view("signed-in", { kind: "failed", code: "unauthorized" }, { kind: "none" }, true).screen, "expired");
});

test("retrying after net keeps net until there is an answer", () => {
  const view = (session: GateSession, detail: GateDetail, probe: GateProbe = { kind: "none" }, opened = false) =>
    accessGateView({ session, detail, probe, opened, online: true, retrying: true });
  const net = { children: "absent", hidden: false, screen: "net", busy: false, focusTitle: false } as const;

  assert.deepEqual(view("failed", { kind: "pending" }), net);
  assert.deepEqual(view("pending", { kind: "pending" }), net);
  assert.deepEqual(view("signed-in", { kind: "pending" }), net);
  assert.deepEqual(view("signed-in", { kind: "failed", code: "http_500" }), net);
  assert.deepEqual(view("signed-in", { kind: "failed", code: "network" }), net);
  assert.deepEqual(view("signed-in", { kind: "failed", code: "not_found" }, { kind: "pending" }), net);
  assert.deepEqual(view("signed-in", { kind: "failed", code: "not_found" }, { kind: "failed", code: "http_500" }), net);
  assert.equal(view("signed-out", { kind: "pending" }).screen, "login");
  assert.deepEqual(view("signed-in", { kind: "ok" }), {
    children: "mounted",
    hidden: false,
    screen: null,
    busy: false,
    focusTitle: false,
  });
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "denied" }).screen,
    "denied",
  );
  assert.equal(
    view("signed-in", { kind: "failed", code: "not_found" }, { kind: "answered", access: "missing" }).screen,
    "missing",
  );

  assert.deepEqual(view("failed", { kind: "pending" }, { kind: "none" }, true), {
    children: "mounted",
    hidden: false,
    screen: null,
    busy: false,
    focusTitle: false,
  });
  assert.deepEqual(view("signed-in", { kind: "pending" }, { kind: "none" }, true), {
    children: "mounted",
    hidden: false,
    screen: null,
    busy: false,
    focusTitle: false,
  });
  assert.equal(view("signed-in", { kind: "failed", code: "http_500" }, { kind: "none" }, true).screen, null);
  assert.equal(view("signed-in", { kind: "failed", code: "unauthorized" }, { kind: "none" }, true).screen, "expired");
});
