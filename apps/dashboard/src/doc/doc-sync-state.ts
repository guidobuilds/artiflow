export type DocServerConnection = "offline" | "connecting" | "online";

export type DocSyncViewInput = {
  readOnly: boolean;
  browserOnline: boolean;
  connection: DocServerConnection;
  localPending: boolean;
  queuedPending: boolean;
  quietPending?: boolean;
  hasConflict: boolean;
  rejected: boolean;
  preparationFailed?: boolean;
};

export type DocStatusLabel =
  | "Read-only"
  | "Offline"
  | "Connecting…"
  | "Connected"
  | "Saved"
  | "Saving…"
  | "Unsaved changes"
  | "Conflict"
  | "Error";

export type DocSyncView = {
  connectionLabel: Extract<DocStatusLabel, "Read-only" | "Offline" | "Connecting…" | "Connected">;
  saveLabel: Extract<DocStatusLabel, "Saved" | "Saving…" | "Unsaved changes" | "Conflict" | "Error">;
  tone: "ok" | "warn" | "bad";
  announcement: string | null;
};

export function deriveDocSyncView(input: DocSyncViewInput): DocSyncView {
  if (input.readOnly) {
    return { connectionLabel: "Read-only", saveLabel: "Saved", tone: "ok", announcement: null };
  }
  const offline = !input.browserOnline || input.connection === "offline";
  const connecting = !offline && input.connection === "connecting";
  const connectionLabel: DocSyncView["connectionLabel"] = offline
    ? "Offline"
    : connecting
      ? "Connecting…"
      : "Connected";
  const pending = input.localPending || input.queuedPending;
  const saveLabel: DocSyncView["saveLabel"] = input.hasConflict
    ? "Conflict"
    : input.rejected || input.preparationFailed === true
      ? "Error"
      : offline
        ? pending
          ? "Unsaved changes"
          : "Saved"
        : connecting
          ? pending
            ? "Unsaved changes"
            : "Saved"
          : pending || input.quietPending === true
            ? "Saving…"
            : "Saved";
  const announcement = offline
    ? "Connection lost. Changes are kept locally."
    : input.hasConflict
      ? "Conflict: both versions are kept until you resolve it."
      : input.rejected || input.preparationFailed === true
        ? "The last change could not be saved."
        : null;
  const tone: DocSyncView["tone"] =
    saveLabel === "Conflict" || saveLabel === "Error" || connectionLabel === "Offline"
      ? "bad"
      : saveLabel === "Saving…" || saveLabel === "Unsaved changes" || connectionLabel === "Connecting…"
        ? "warn"
        : "ok";
  return { connectionLabel, saveLabel, tone, announcement };
}
