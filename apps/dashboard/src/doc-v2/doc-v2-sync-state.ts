export type DocV2ServerConnection = "offline" | "connecting" | "online";

export type DocV2SyncViewInput = {
  readOnly: boolean;
  browserOnline: boolean;
  connection: DocV2ServerConnection;
  localPending: boolean;
  queuedPending: boolean;
  hasConflict: boolean;
  rejected: boolean;
  preparationFailed?: boolean;
};

export type DocV2StatusLabel =
  | "Read-only"
  | "Offline"
  | "Connecting…"
  | "Connected"
  | "Saved"
  | "Saving…"
  | "Unsaved changes"
  | "Conflict"
  | "Error";

export type DocV2SyncView = {
  connectionLabel: Extract<DocV2StatusLabel, "Read-only" | "Offline" | "Connecting…" | "Connected">;
  saveLabel: Extract<DocV2StatusLabel, "Saved" | "Saving…" | "Unsaved changes" | "Conflict" | "Error">;
  tone: "ok" | "warn" | "bad";
  announcement: string | null;
};

export function deriveDocV2SyncView(input: DocV2SyncViewInput): DocV2SyncView {
  if (input.readOnly) {
    return { connectionLabel: "Read-only", saveLabel: "Saved", tone: "ok", announcement: null };
  }
  const offline = !input.browserOnline || input.connection === "offline";
  const connecting = !offline && input.connection === "connecting";
  const connectionLabel: DocV2SyncView["connectionLabel"] = offline
    ? "Offline"
    : connecting
      ? "Connecting…"
      : "Connected";
  const pending = input.localPending || input.queuedPending;
  const saveLabel: DocV2SyncView["saveLabel"] = input.hasConflict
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
          : pending
            ? "Saving…"
            : "Saved";
  const announcement = offline
    ? "Connection lost. Changes are kept locally."
    : input.hasConflict
      ? "Conflict: both versions are kept until you resolve it."
      : input.rejected || input.preparationFailed === true
        ? "The last change could not be saved."
        : null;
  const tone: DocV2SyncView["tone"] =
    saveLabel === "Conflict" || saveLabel === "Error" || connectionLabel === "Offline"
      ? "bad"
      : saveLabel === "Saving…" || saveLabel === "Unsaved changes" || connectionLabel === "Connecting…"
        ? "warn"
        : "ok";
  return { connectionLabel, saveLabel, tone, announcement };
}
