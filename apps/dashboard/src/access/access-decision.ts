import { accessFailureOf, type AccessProbe, type AccessReason } from "@artiflow/domain/artifact-access";

export type GateSession = "pending" | "signed-out" | "signed-in" | "failed";

export type GateDetail =
  { readonly kind: "pending" } | { readonly kind: "ok" } | { readonly kind: "failed"; readonly code: string };

export type GateProbe =
  | { readonly kind: "none" }
  | { readonly kind: "pending" }
  | { readonly kind: "answered"; readonly access: AccessProbe }
  | { readonly kind: "failed"; readonly code: string };

export type GateView = {
  readonly children: "mounted" | "absent";
  readonly hidden: boolean;
  readonly screen: AccessReason | null;
  readonly busy: boolean;
  readonly focusTitle: boolean;
};

const mounted = (hidden: boolean, screen: AccessReason | null, focusTitle: boolean): GateView => ({
  children: "mounted",
  hidden,
  screen,
  busy: false,
  focusTitle,
});

const absent = (screen: AccessReason | null, busy: boolean): GateView => ({
  children: "absent",
  hidden: false,
  screen,
  busy,
  focusTitle: false,
});

const failureScreen = (code: string, opened: boolean, access?: AccessProbe): AccessReason | null => {
  const decision = accessFailureOf({
    code,
    state: opened ? "open" : "closed",
    ...(access === undefined ? {} : { access }),
  });
  return decision.kind === "screen" ? decision.reason : null;
};

export function accessGateView(input: {
  readonly session: GateSession;
  readonly detail: GateDetail;
  readonly probe: GateProbe;
  readonly opened: boolean;
  readonly online?: boolean;
  readonly retrying?: boolean;
}): GateView {
  const { session, detail, probe, opened } = input;
  if (!opened && input.online === false) {
    if (session === "pending" || session === "failed") return absent("net", false);
    if (session === "signed-in" && (detail.kind === "pending" || detail.kind === "failed")) return absent("net", false);
  }
  if (!opened && input.retrying === true) {
    const needsProbe =
      detail.kind === "failed" && accessFailureOf({ code: detail.code, state: "closed" }).kind === "ask";
    const answered =
      session === "signed-out" ||
      (session === "signed-in" && (detail.kind === "ok" || (needsProbe && probe.kind === "answered")));
    if (!answered) return absent("net", false);
  }
  if (session === "pending") return opened ? mounted(false, null, false) : absent(null, true);
  if (session === "signed-out") return opened ? mounted(true, "expired", true) : absent("login", false);
  if (session === "failed")
    return opened ? mounted(false, null, false) : absent(input.online === false ? "net" : "server", false);

  if (detail.kind === "pending") return opened ? mounted(false, null, false) : absent(null, true);
  if (detail.kind === "ok") return mounted(false, null, false);

  const needsProbe = accessFailureOf({ code: detail.code, state: "closed" }).kind === "ask";
  if (!needsProbe) {
    const reason = failureScreen(detail.code, opened);
    if (reason !== null) return opened ? mounted(true, reason, true) : absent(reason, false);
    return opened ? mounted(false, null, false) : absent(null, true);
  }
  if (probe.kind === "none" || probe.kind === "pending")
    return opened ? mounted(false, null, false) : absent(null, true);
  if (probe.kind === "failed") {
    const reason = failureScreen(probe.code, opened);
    if (reason !== null) return opened ? mounted(true, reason, true) : absent(reason, false);
    return opened ? mounted(false, null, false) : absent(null, true);
  }
  const reason = failureScreen(detail.code, opened, probe.access);
  if (reason !== null) return opened ? mounted(true, reason, true) : absent(reason, false);
  return opened ? mounted(false, null, false) : absent(null, true);
}
