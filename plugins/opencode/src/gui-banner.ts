import type { ConsentStatus } from "./gui-auth.ts";
import type { ViewerEmbedPhase } from "./panel/viewer-embed.ts";

export type BannerAction = "sign-in" | "reload" | "cancel" | "open";

export interface BannerButton {
  readonly label: string;
  readonly action: BannerAction;
  readonly primary: boolean;
}

export interface Banner {
  readonly text: string;
  readonly role: "status" | "alert";
  readonly busy: boolean;
  readonly buttons: readonly BannerButton[];
}

export interface BannerInput {
  readonly consent: ConsentStatus;
  readonly consentError: string;
  readonly phase: ViewerEmbedPhase;
  readonly message: string;
}

const WAITING_CONSENT = "Waiting for consent in your browser…";
const MISSING = "This artifact does not exist (or was deleted) on the instance.";
const SIGN_IN_REQUIRED = "Sign in to Artiflow to view this artifact.";
const DENIED = "You do not have access to this artifact.";

const signIn: BannerButton = { label: "Sign in to Artiflow", action: "sign-in", primary: true };
const reload: BannerButton = { label: "Reload artifact", action: "reload", primary: true };
const cancel: BannerButton = { label: "Cancel", action: "cancel", primary: false };
const open: BannerButton = { label: "Open in browser", action: "open", primary: false };

const banner = (text: string, role: Banner["role"], busy: boolean, buttons: BannerButton[]): Banner => ({
  text,
  role,
  busy,
  buttons,
});

export function bannerFor(input: BannerInput): Banner | undefined {
  if (input.consent === "pending") return banner(WAITING_CONSENT, "status", true, [cancel]);
  if (input.consent === "error" && input.consentError)
    return banner(input.consentError, "alert", false, [signIn, open]);
  if (input.phase === "login") return banner(SIGN_IN_REQUIRED, "status", false, [signIn, open]);
  if (input.phase === "missing") return banner(MISSING, "alert", false, [reload, open]);
  if (input.phase === "denied") return banner(DENIED, "alert", false, [reload, open]);
  if (input.phase === "error") return banner(input.message, "alert", false, [reload, open]);
  return undefined;
}
