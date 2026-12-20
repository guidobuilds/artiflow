import type { Recovery } from "./constants.ts";

export const SEQUENCE_RECOVERY_STEP =
  "Re-read, rebuild the batch against what you read, and apply it with baseSeq set to the currentSeq of this refusal.";
export const REPLAY_RECOVERY_STEP = "Send the corrected batch with a new idempotencyKey and baseSeq set to currentSeq.";
export const ARTBOARD_RECOVERY_STEP = "Use the htmlSha256 it reports as htmlDigest and rebuild the element operations.";
export const REVISION_RECOVERY_STEP =
  "Use the current revisionId as expectedRevisionId after merging your change into what you read.";
export const STALE_BLOCK_RECOVERY_STEP =
  "Read the current text of that block and rebuild the operation against the hash and rev it reports.";
export const UNKNOWN_BLOCK_RECOVERY_STEP =
  "Find the block you meant by searching the current draft, then address the id it answers.";

const SEQUENCE_REFUSALS = new Set(["concurrent_edit", "sequence_required", "base_sequence_is_stale", "sequence_taken"]);
const REPLAY_REFUSALS = new Set(["request_payload_mismatch", "replayed_rejection"]);
const ARTIFACT_CAS_TOOLS = new Set(["artifact_write", "artifact_commit"]);
const ARTIFACT_CAS_REFUSALS = new Set(["concurrent_commit", "conflict"]);

export type RecoveryRequest = {
  artifactId: string;
  tabId?: string;
  frameId?: string;
  blockId?: string;
  searchText?: string;
};

const tabbed = (request: RecoveryRequest): Record<string, unknown> =>
  request.tabId === undefined
    ? { artifactId: request.artifactId }
    : { artifactId: request.artifactId, tabId: request.tabId };

const recovery = (tool: string, args: Record<string, unknown>, nextStep: string): Recovery => ({
  tool,
  arguments: args,
  nextStep,
  resend: false,
});

export const recoveryFor = (
  tool: string,
  refusal: { error: string; message?: string } & Record<string, unknown>,
  request: RecoveryRequest,
): Recovery | undefined => {
  const is = (name: string): boolean => refusal.error === name || refusal.message === name;
  const named = (set: Set<string>): boolean =>
    set.has(refusal.error) || (refusal.message !== undefined && set.has(refusal.message));
  if (named(REPLAY_REFUSALS)) return recovery(tool, {}, REPLAY_RECOVERY_STEP);
  if (tool === "scene_apply") {
    if (named(SEQUENCE_REFUSALS))
      return recovery("scene_outline", { artifactId: request.artifactId }, SEQUENCE_RECOVERY_STEP);
    if (is("stale_artboard"))
      return recovery(
        "scene_read",
        request.frameId === undefined
          ? { artifactId: request.artifactId }
          : { artifactId: request.artifactId, frameId: request.frameId },
        ARTBOARD_RECOVERY_STEP,
      );
    return undefined;
  }
  if (tool === "document_apply") {
    if (named(SEQUENCE_REFUSALS)) return recovery("document_outline", tabbed(request), SEQUENCE_RECOVERY_STEP);
    if (is("stale_block"))
      return recovery(
        "document_read",
        request.blockId === undefined ? tabbed(request) : { ...tabbed(request), blockIds: [request.blockId] },
        STALE_BLOCK_RECOVERY_STEP,
      );
    if (is("unknown_block"))
      return recovery(
        "document_query",
        {
          ...tabbed(request),
          ...(request.searchText === undefined ? {} : { text: request.searchText }),
        },
        UNKNOWN_BLOCK_RECOVERY_STEP,
      );
    return undefined;
  }
  if (tool === "document_v2_apply") {
    if (named(SEQUENCE_REFUSALS)) return recovery("document_v2_read", tabbed(request), SEQUENCE_RECOVERY_STEP);
    if (is("node_not_found") || is("guard_mismatch"))
      return recovery(
        "document_v2_read",
        tabbed(request),
        "Read the current nodes and guards with document_v2_read, then rebuild the operation against what it answers.",
      );
    return undefined;
  }
  if (ARTIFACT_CAS_TOOLS.has(tool) && ARTIFACT_CAS_REFUSALS.has(refusal.error) && request.artifactId !== "")
    return recovery("artifact_get", { artifactId: request.artifactId }, REVISION_RECOVERY_STEP);
  return undefined;
};
