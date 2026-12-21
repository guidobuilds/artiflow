import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

import { queryKeys } from "@/query/keys.ts";

const CHANNEL_LABEL: Record<DocV2SuggestionSurface, string> = {
  web: "Web",
  mcp: "MCP",
  plugin: "Plugin",
  api: "API",
};

export type DocV2SuggestionSurface = "web" | "mcp" | "plugin" | "api";
export type DocV2SuggestionStatus = "open" | "accepted" | "rejected" | "withdrawn";
export type DocV2SuggestionGroupBy = "block" | "section" | "category" | "author" | "intervention";
export type DocV2SuggestionVerdict = "accept" | "reject" | "withdraw";

export type DocV2SuggestionActor = {
  readonly authorId: string;
  readonly authorKind: "person" | "agent";
  readonly surface: DocV2SuggestionSurface;
  readonly authorName: string | null;
};

export type DocV2SuggestionPreview = {
  readonly nodeId: string;
  readonly exists: boolean;
  readonly kind: string | null;
  readonly text: string | null;
};

export type DocV2SuggestionEntry = {
  readonly id: string;
  readonly artifactId: string;
  readonly tabId: string;
  readonly status: DocV2SuggestionStatus;
  readonly category: string;
  readonly intervention: string | null;
  readonly author: DocV2SuggestionActor;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly decidedAuthor: DocV2SuggestionActor | null;
  readonly baseSeq: number;
  readonly asOf: string;
  readonly members: readonly string[];
  readonly sectionNodeId: string | null;
  readonly original: readonly DocV2SuggestionPreview[];
  readonly proposed: readonly DocV2SuggestionPreview[];
  readonly current: readonly DocV2SuggestionPreview[];
  readonly diverged: boolean;
};

export type DocV2SuggestionGroup = {
  readonly groupBy: DocV2SuggestionGroupBy;
  readonly groupKey: string;
  readonly label: string;
  readonly suggestionIds: readonly string[];
  readonly openSuggestionIds: readonly string[];
  readonly count: number;
  readonly openCount: number;
};

export type DocV2SuggestionList = {
  readonly artifactId: string;
  readonly tabId: string;
  readonly suggestions: readonly DocV2SuggestionEntry[];
  readonly groups?: readonly DocV2SuggestionGroup[];
};

export type DocV2SuggestionDecisionValue = {
  readonly artifactId: string;
  readonly tabId: string;
  readonly verdict: DocV2SuggestionVerdict;
  readonly replayed: boolean;
  readonly suggestions: readonly {
    readonly id: string;
    readonly status: DocV2SuggestionStatus;
    readonly decidedAt: string | null;
    readonly decidedBy: string | null;
    readonly decidedAuthor: DocV2SuggestionActor | null;
  }[];
  readonly applied: {
    readonly requestKey: string;
    readonly seq: number;
    readonly appliedOps: number;
  } | null;
};

export type DocV2SuggestionDecisionInput = {
  readonly tabId?: string;
  readonly suggestionId?: string;
  readonly groupBy?: DocV2SuggestionGroupBy;
  readonly groupKey?: string;
  readonly verdict: DocV2SuggestionVerdict;
  readonly idempotencyKey?: string;
  readonly expectedSeq?: number;
  readonly asOf?: string;
};

export type DocV2SuggestionListResult =
  | { readonly ok: true; readonly value: DocV2SuggestionList }
  | { readonly ok: false; readonly status: number; readonly error: string; readonly message: string };

export type DocV2SuggestionDecisionResult =
  | { readonly ok: true; readonly value: DocV2SuggestionDecisionValue }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      readonly message: string;
      readonly original?: readonly DocV2SuggestionPreview[];
      readonly proposed?: readonly DocV2SuggestionPreview[];
      readonly current?: readonly DocV2SuggestionPreview[];
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const suggestionChannelLabel = (surface: DocV2SuggestionSurface): string => CHANNEL_LABEL[surface];

export const suggestionAuthorLabel = (actor: DocV2SuggestionActor): string =>
  `${actor.authorName ?? actor.authorId} (${suggestionChannelLabel(actor.surface)})`;

export const canDecideDocV2Suggestions = (role: ArtifactAccess, locked: boolean): boolean =>
  !locked && (role === "owner" || role === "editor");

export const canWithdrawDocV2Suggestion = (input: {
  readonly role: ArtifactAccess;
  readonly locked: boolean;
  readonly authorId: string;
  readonly currentUserId: string | null;
}): boolean =>
  !input.locked &&
  (input.role === "owner" || input.role === "editor" || input.role === "commenter") &&
  input.currentUserId !== null &&
  input.authorId === input.currentUserId;

const requestKeyToken = (value: string): string => {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

export const suggestionDecisionErrorText = (code: string): string => {
  if (code === "suggestion_is_not_open") return "That suggestion is no longer open.";
  if (code === "suggestion_diverged")
    return "The document changed since this suggestion was made. Compare original, proposed and current text before deciding.";
  if (code === "stale_suggestion") return "The suggestion changed; refresh the list and try again.";
  if (code === "concurrent_edit") return "The document changed while deciding. Refresh and try again.";
  if (code === "suggestion_author_required") return "Only the author can withdraw this suggestion.";
  if (code === "suggestion_not_found" || code === "group_not_found")
    return "That suggestion or group is no longer available.";
  if (code === "block_protected") return "A protected block cannot be changed by this channel.";
  if (code === "artifact_forbidden" || code === "forbidden" || code === "insufficient_scope")
    return "You do not have permission to decide suggestions in this document.";
  if (code === "not_found" || code === "artifact_not_found") return "You no longer have access to this document.";
  return `Could not decide that suggestion (${code}).`;
};

const previewText = (previews: readonly DocV2SuggestionPreview[]): string =>
  previews
    .map((entry) => (entry.exists ? (entry.text ?? "") : "(absent)"))
    .filter((text) => text.length > 0)
    .join(" / ") || "(empty)";

const parsePreview = (value: unknown): DocV2SuggestionPreview | null => {
  if (!isRecord(value) || typeof value.nodeId !== "string" || typeof value.exists !== "boolean") return null;
  return {
    nodeId: value.nodeId,
    exists: value.exists,
    kind: typeof value.kind === "string" ? value.kind : null,
    text: typeof value.text === "string" ? value.text : null,
  };
};

const parsePreviewList = (value: unknown): DocV2SuggestionPreview[] => {
  if (!Array.isArray(value)) return [];
  return value.map(parsePreview).filter((entry): entry is DocV2SuggestionPreview => entry !== null);
};

const parseActor = (value: unknown): DocV2SuggestionActor | null => {
  if (!isRecord(value)) return null;
  if (typeof value.authorId !== "string") return null;
  if (value.authorKind !== "person" && value.authorKind !== "agent") return null;
  if (value.surface !== "web" && value.surface !== "mcp" && value.surface !== "plugin" && value.surface !== "api")
    return null;
  return {
    authorId: value.authorId,
    authorKind: value.authorKind,
    surface: value.surface,
    authorName: typeof value.authorName === "string" ? value.authorName : null,
  };
};

const parseSuggestion = (value: unknown): DocV2SuggestionEntry | null => {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.artifactId !== "string") return null;
  if (typeof value.tabId !== "string" || typeof value.createdAt !== "string") return null;
  const author = parseActor(value.author);
  if (author === null) return null;
  if (
    value.status !== "open" &&
    value.status !== "accepted" &&
    value.status !== "rejected" &&
    value.status !== "withdrawn"
  )
    return null;
  return {
    id: value.id,
    artifactId: value.artifactId,
    tabId: value.tabId,
    status: value.status,
    category: typeof value.category === "string" ? value.category : "mixed",
    intervention: typeof value.intervention === "string" ? value.intervention : null,
    author,
    createdAt: value.createdAt,
    decidedAt: typeof value.decidedAt === "string" ? value.decidedAt : null,
    decidedBy: typeof value.decidedBy === "string" ? value.decidedBy : null,
    decidedAuthor: parseActor(value.decidedAuthor),
    baseSeq: typeof value.baseSeq === "number" ? value.baseSeq : 0,
    asOf: typeof value.asOf === "string" ? value.asOf : "",
    members: Array.isArray(value.members)
      ? value.members.filter((entry): entry is string => typeof entry === "string")
      : [],
    sectionNodeId: typeof value.sectionNodeId === "string" ? value.sectionNodeId : null,
    original: parsePreviewList(value.original),
    proposed: parsePreviewList(value.proposed),
    current: parsePreviewList(value.current),
    diverged: value.diverged === true,
  };
};

const parseGroup = (value: unknown): DocV2SuggestionGroup | null => {
  if (!isRecord(value) || typeof value.groupKey !== "string" || typeof value.label !== "string") return null;
  if (
    value.groupBy !== "block" &&
    value.groupBy !== "section" &&
    value.groupBy !== "category" &&
    value.groupBy !== "author" &&
    value.groupBy !== "intervention"
  )
    return null;
  const ids = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    groupBy: value.groupBy,
    groupKey: value.groupKey,
    label: value.label,
    suggestionIds: ids(value.suggestionIds),
    openSuggestionIds: ids(value.openSuggestionIds),
    count: typeof value.count === "number" ? value.count : 0,
    openCount: typeof value.openCount === "number" ? value.openCount : 0,
  };
};

export async function listDocV2Suggestions(
  artifactId: string,
  input: { readonly tabId: string; readonly groupBy: DocV2SuggestionGroupBy },
): Promise<DocV2SuggestionListResult> {
  const query = new URLSearchParams({ tabId: input.tabId, groupBy: input.groupBy });
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/suggestions?${query.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
  } catch {
    return { ok: false, status: 0, error: "network", message: "Could not load suggestions." };
  }
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  if (!response.ok) {
    const error = typeof body.error === "string" ? body.error : "suggestions_failed";
    const message = typeof body.message === "string" ? body.message : error;
    return { ok: false, status: response.status, error, message };
  }
  if (typeof body.artifactId !== "string" || typeof body.tabId !== "string" || !Array.isArray(body.suggestions))
    return { ok: false, status: response.status, error: "unreadable_answer", message: "Could not read suggestions." };
  const suggestions = body.suggestions
    .map(parseSuggestion)
    .filter((entry): entry is DocV2SuggestionEntry => entry !== null);
  const groups = Array.isArray(body.groups)
    ? body.groups.map(parseGroup).filter((entry): entry is DocV2SuggestionGroup => entry !== null)
    : [];
  return {
    ok: true,
    value: {
      artifactId: body.artifactId,
      tabId: body.tabId,
      suggestions,
      ...(Array.isArray(body.groups) ? { groups } : {}),
    },
  };
}

export async function createDocV2Suggestion(
  artifactId: string,
  input: { tabId: string; ops: readonly Record<string, unknown>[]; baseSeq?: number },
): Promise<{ ok: true; id: string } | { ok: false; error: string; message: string }> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/suggestions`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: window.location.origin,
      },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, error: "network", message: "Could not send the suggestion." };
  }
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  if (!response.ok) {
    return {
      ok: false,
      error: typeof body.error === "string" ? body.error : "suggestion_failed",
      message:
        typeof body.message === "string" ? suggestionDecisionErrorText(body.message) : "Could not send the suggestion.",
    };
  }
  return { ok: true, id: typeof body.id === "string" ? body.id : "" };
}

export async function decideDocV2Suggestion(
  artifactId: string,
  input: DocV2SuggestionDecisionInput,
): Promise<DocV2SuggestionDecisionResult> {
  let response: Response;
  try {
    response = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/doc-v2/suggestions/decide`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: window.location.origin,
      },
      body: JSON.stringify(input),
    });
  } catch {
    return { ok: false, status: 0, error: "network", message: "Could not decide that suggestion." };
  }
  let payload: unknown = null;
  try {
    payload = (await response.json()) as unknown;
  } catch {
    payload = null;
  }
  const body = isRecord(payload) ? payload : {};
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: typeof body.error === "string" ? body.error : "decision_failed",
      message: typeof body.message === "string" ? body.message : "Could not decide that suggestion.",
      ...(Array.isArray(body.original) ? { original: parsePreviewList(body.original) } : {}),
      ...(Array.isArray(body.proposed) ? { proposed: parsePreviewList(body.proposed) } : {}),
      ...(Array.isArray(body.current) ? { current: parsePreviewList(body.current) } : {}),
    };
  }
  if (
    typeof body.artifactId !== "string" ||
    typeof body.tabId !== "string" ||
    (body.verdict !== "accept" && body.verdict !== "reject" && body.verdict !== "withdraw") ||
    (body.replayed !== true && body.replayed !== false) ||
    !Array.isArray(body.suggestions)
  ) {
    return { ok: false, status: response.status, error: "unreadable_answer", message: "Could not read the decision." };
  }
  const decided = body.suggestions
    .map(
      (
        entry,
      ): {
        id: string;
        status: DocV2SuggestionStatus;
        decidedAt: string | null;
        decidedBy: string | null;
        decidedAuthor: DocV2SuggestionActor | null;
      } | null => {
        if (!isRecord(entry) || typeof entry.id !== "string") return null;
        if (
          entry.status !== "open" &&
          entry.status !== "accepted" &&
          entry.status !== "rejected" &&
          entry.status !== "withdrawn"
        )
          return null;
        return {
          id: entry.id,
          status: entry.status,
          decidedAt: typeof entry.decidedAt === "string" ? entry.decidedAt : null,
          decidedBy: typeof entry.decidedBy === "string" ? entry.decidedBy : null,
          decidedAuthor: parseActor(entry.decidedAuthor),
        };
      },
    )
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const appliedRaw = isRecord(body.applied) ? body.applied : null;
  return {
    ok: true,
    value: {
      artifactId: body.artifactId,
      tabId: body.tabId,
      verdict: body.verdict,
      replayed: body.replayed,
      suggestions: decided,
      applied:
        appliedRaw === null
          ? null
          : {
              requestKey: typeof appliedRaw.requestKey === "string" ? appliedRaw.requestKey : "",
              seq: typeof appliedRaw.seq === "number" ? appliedRaw.seq : 0,
              appliedOps: typeof appliedRaw.appliedOps === "number" ? appliedRaw.appliedOps : 0,
            },
    },
  };
}

const STATUS_LABEL: Record<DocV2SuggestionStatus, string> = {
  open: "Open",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export type DocV2SuggestionsProps = {
  artifactId: string;
  tabId: string;
  role: ArtifactAccess;
  locked: boolean;
  currentUserId: string | null;
  documentSeq?: number;
  onNotice?: (message: string) => void;
  hideControl?: boolean;
  onEntriesChange?: (entries: readonly DocV2SuggestionEntry[]) => void;
};

export type DocV2SuggestionsHandle = { open: () => void };

export const DocV2Suggestions = forwardRef<DocV2SuggestionsHandle, DocV2SuggestionsProps>(function DocV2Suggestions(
  { artifactId, tabId, role, locked, currentUserId, documentSeq, onNotice, hideControl = false, onEntriesChange },
  ref,
) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [statusFilter, setStatusFilter] = useState<"open" | "all" | "accepted" | "rejected" | "withdrawn">("open");
  const [groupBy, setGroupBy] = useState<DocV2SuggestionGroupBy>("block");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState("");
  const lastDocumentSeq = useRef<number | null>(null);

  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }));

  const suggestionsQuery = useQuery({
    queryKey: queryKeys.artifact.docV2Suggestions(artifactId, tabId, groupBy),
    queryFn: () => listDocV2Suggestions(artifactId, { tabId, groupBy }),
    staleTime: 0,
    refetchInterval: 3000,
    refetchOnWindowFocus: true,
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.artifact.docV2Suggestions(artifactId) });
  };

  useEffect(() => {
    if (documentSeq === undefined) return;
    if (lastDocumentSeq.current === null) {
      lastDocumentSeq.current = documentSeq;
      return;
    }
    if (lastDocumentSeq.current === documentSeq) return;
    lastDocumentSeq.current = documentSeq;
    refresh();
  }, [documentSeq, artifactId]);

  const answer = suggestionsQuery.data;
  const suggestions = answer?.ok === true ? answer.value.suggestions : [];
  const suggestionsRef = useRef(suggestions);
  suggestionsRef.current = suggestions;
  const entriesSignature = suggestions
    .map(
      (entry) =>
        `${entry.id}:${entry.status}:${entry.diverged}:${entry.proposed.map((preview) => preview.text ?? "").join("|")}`,
    )
    .join(";");
  const closePanel = (): void => {
    setOpen(false);
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  };

  useEffect(() => {
    onEntriesChange?.(suggestionsRef.current);
  }, [entriesSignature, onEntriesChange]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closePanel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const allGroups = answer?.ok === true ? (answer.value.groups ?? []) : [];
  const openCount = suggestions.filter((entry) => entry.status === "open").length;
  const filtered = statusFilter === "all" ? suggestions : suggestions.filter((entry) => entry.status === statusFilter);
  const byId = new Map(suggestions.map((entry) => [entry.id, entry] as const));
  const visibleIds = new Set(filtered.map((entry) => entry.id));
  const displayGroups = allGroups
    .map((group) => {
      const ids = group.suggestionIds.filter((id) => visibleIds.has(id));
      const openIds = group.openSuggestionIds.filter((id) => visibleIds.has(id));
      return { ...group, suggestionIds: ids, openSuggestionIds: openIds, count: ids.length, openCount: openIds.length };
    })
    .filter((group) => group.count > 0);
  const canDecide = canDecideDocV2Suggestions(role, locked);
  const status: "loading" | "ready" | "error" = suggestionsQuery.isPending
    ? "loading"
    : suggestionsQuery.isError || (answer !== undefined && !answer.ok)
      ? "error"
      : "ready";
  const loadError =
    answer !== undefined && !answer.ok ? answer.message : suggestionsQuery.isError ? "Could not load suggestions." : "";

  const runDecision = async (
    input: DocV2SuggestionDecisionInput,
    key: string,
    successMessage: string,
  ): Promise<void> => {
    if (busyKey !== null) return;
    setBusyKey(key);
    setDecisionError("");
    const result = await decideDocV2Suggestion(artifactId, input);
    setBusyKey(null);
    if (!result.ok) {
      setDecisionError(suggestionDecisionErrorText(result.message === "" ? result.error : result.message));
      return;
    }
    refresh();
    onNotice?.(result.value.replayed ? `${successMessage} (replayed without applying twice)` : successMessage);
  };

  const decideOne = (entry: DocV2SuggestionEntry, verdict: DocV2SuggestionVerdict): void => {
    void runDecision(
      {
        tabId,
        suggestionId: entry.id,
        verdict,
        idempotencyKey: `sug-ui-${verdict}-${entry.id}-${crypto.randomUUID()}`,
        ...(entry.asOf === "" ? {} : { asOf: entry.asOf }),
      },
      `${verdict}:${entry.id}`,
      verdict === "accept"
        ? "Suggestion accepted and applied."
        : verdict === "reject"
          ? "Suggestion rejected."
          : "Suggestion withdrawn.",
    );
  };

  const decideGroup = (group: DocV2SuggestionGroup, verdict: "accept" | "reject"): void => {
    const groupToken = requestKeyToken(`${group.groupBy}:${group.groupKey}:${group.openSuggestionIds.join(",")}`);
    void runDecision(
      {
        tabId,
        groupBy: group.groupBy,
        groupKey: group.groupKey,
        verdict,
        idempotencyKey: `sug-ui-${verdict}-${group.groupBy}-${groupToken}-${crypto.randomUUID()}`,
      },
      `${verdict}:${group.groupKey}`,
      verdict === "accept" ? "Group accepted and applied atomically." : "Group rejected.",
    );
  };

  const renderCard = (entry: DocV2SuggestionEntry) => {
    const withdrawable = canWithdrawDocV2Suggestion({
      role,
      locked,
      authorId: entry.author.authorId,
      currentUserId,
    });
    const acceptAvailable = canDecide && !entry.diverged;
    return (
      <article
        key={entry.id}
        aria-label={`Suggestion ${entry.id}`}
        data-suggestion-id={entry.id}
        data-suggestion-status={entry.status}
        className="flex flex-col gap-1 rounded border border-line p-2 text-[12px]"
      >
        <header className="flex flex-wrap items-center gap-2">
          <strong className="uppercase tracking-wide text-[11px] text-fg-muted">{entry.category}</strong>
          <span
            className={`rounded px-1.5 py-0.5 text-[11px] ${entry.status === "open" ? "bg-accent/15 text-accent" : "bg-surface text-fg-muted"}`}
          >
            {STATUS_LABEL[entry.status]}
          </span>
          <span className="flex-1" />
          <span>{suggestionAuthorLabel(entry.author)}</span>
        </header>
        {entry.intervention === null ? null : (
          <p className="m-0 text-[11px] text-fg-muted">Intervention: {entry.intervention}</p>
        )}
        <p className="m-0">
          <span className="text-fg-muted">Original: </span>
          {previewText(entry.original)}
        </p>
        <p className="m-0">
          <span className="text-fg-muted">Proposed: </span>
          {previewText(entry.proposed)}
        </p>
        {entry.diverged ? (
          <>
            <p role="alert" className="m-0 text-[11px] text-danger-text">
              Content changed since this suggestion was made.
            </p>
            <p className="m-0 text-[11px] text-fg-muted">
              Accept is unavailable while the text differs; reject or withdraw it instead.
            </p>
            <p className="m-0">
              <span className="text-fg-muted">Current: </span>
              {previewText(entry.current)}
            </p>
          </>
        ) : null}
        {entry.decidedAuthor === null ? null : (
          <p className="m-0 text-[11px] text-fg-muted">Decided by {suggestionAuthorLabel(entry.decidedAuthor)}</p>
        )}
        {entry.status !== "open" ? null : (
          <div className="mt-1 flex flex-wrap gap-1">
            {canDecide ? (
              <>
                {acceptAvailable ? (
                  <button
                    type="button"
                    className="rounded border border-line px-2 py-0.5 text-[11px] disabled:opacity-50"
                    disabled={busyKey !== null}
                    onClick={() => decideOne(entry, "accept")}
                  >
                    Accept
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rounded border border-line px-2 py-0.5 text-[11px] disabled:opacity-50"
                  disabled={busyKey !== null}
                  onClick={() => decideOne(entry, "reject")}
                >
                  Reject
                </button>
              </>
            ) : null}
            {withdrawable ? (
              <button
                type="button"
                className="rounded border border-line px-2 py-0.5 text-[11px] disabled:opacity-50"
                disabled={busyKey !== null}
                onClick={() => decideOne(entry, "withdraw")}
              >
                Withdraw
              </button>
            ) : null}
          </div>
        )}
      </article>
    );
  };

  return (
    <>
      {hideControl ? null : (
        <div role="group" aria-label="Suggestions" className="flex items-center gap-1 text-[12px]">
          <span className="font-medium">{openCount} open</span>
          <button
            ref={triggerRef}
            type="button"
            className="rounded px-1.5 py-0.5 underline"
            aria-expanded={open}
            onClick={() => (open ? closePanel() : setOpen(true))}
          >
            {open ? "Hide suggestions" : "Show suggestions"}
          </button>
        </div>
      )}
      {open ? (
        <aside
          aria-label="Suggestions panel"
          data-doc-v2-suggestions=""
          className="fixed top-0 right-0 z-40 flex h-dvh w-[min(400px,100vw)] flex-col border-l border-line bg-bg shadow-lg"
        >
          <header className="flex items-center gap-2 border-b border-line px-3 py-2">
            <h2 className="m-0 flex-1 text-[14px] font-semibold">Suggestions</h2>
            <button
              type="button"
              aria-label="Close suggestions"
              className="rounded border border-line px-2 py-1 text-[12px]"
              onClick={closePanel}
            >
              Close
            </button>
          </header>
          <div className="flex flex-col gap-3 overflow-y-auto p-3 text-[13px]">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
                Group suggestions by
                <select
                  aria-label="Group suggestions by"
                  className="rounded border border-line bg-surface px-1 py-1 text-[13px]"
                  value={groupBy}
                  onChange={(event) => setGroupBy(event.target.value as DocV2SuggestionGroupBy)}
                >
                  <option value="block">Block</option>
                  <option value="section">Section</option>
                  <option value="category">Category</option>
                  <option value="author">Author</option>
                  <option value="intervention">Intervention</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[12px] text-fg-muted">
                Suggestion status
                <select
                  aria-label="Suggestion status"
                  className="rounded border border-line bg-surface px-1 py-1 text-[13px]"
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
                >
                  <option value="open">Open</option>
                  <option value="all">All statuses</option>
                  <option value="accepted">Accepted</option>
                  <option value="rejected">Rejected</option>
                  <option value="withdrawn">Withdrawn</option>
                </select>
              </label>
            </div>
            {canDecide ? null : (
              <p className="m-0 text-[12px] text-fg-muted">
                Review only: accepting or rejecting suggestions needs edit permission.
              </p>
            )}
            {decisionError === "" ? null : (
              <p role="alert" className="m-0 text-[12px] text-danger-text">
                {decisionError}
              </p>
            )}
            {status === "error" ? (
              <div role="alert" className="flex flex-col gap-2">
                <p className="m-0 text-[12px] text-danger-text">{loadError}</p>
                <button
                  type="button"
                  className="w-fit rounded border border-line px-2 py-1 text-[12px]"
                  onClick={refresh}
                >
                  Retry
                </button>
              </div>
            ) : null}
            {status === "loading" && suggestions.length === 0 ? (
              <p className="m-0 text-[12px] text-fg-muted">Loading suggestions…</p>
            ) : null}
            {status === "ready" && filtered.length === 0 ? (
              <p className="m-0 text-[12px] text-fg-muted">No suggestions to review.</p>
            ) : null}
            {displayGroups.map((group) => (
              <section
                key={group.groupKey}
                aria-label={`Group ${group.label}`}
                data-suggestion-group={group.groupKey}
                className="flex flex-col gap-2"
              >
                <header className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 flex-1 text-[13px] font-semibold">{group.label}</h3>
                  <span className="text-[11px] text-fg-muted">
                    {group.openCount} open / {group.count}
                  </span>
                </header>
                {canDecide && group.openCount > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {group.openSuggestionIds.some((id) => byId.get(id)?.diverged === true) ? null : (
                      <button
                        type="button"
                        aria-label={`Accept group ${group.label}`}
                        className="rounded border border-line px-2 py-0.5 text-[11px] disabled:opacity-50"
                        disabled={busyKey !== null}
                        onClick={() => decideGroup(group, "accept")}
                      >
                        Accept group
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Reject group ${group.label}`}
                      className="rounded border border-line px-2 py-0.5 text-[11px] disabled:opacity-50"
                      disabled={busyKey !== null}
                      onClick={() => decideGroup(group, "reject")}
                    >
                      Reject group
                    </button>
                  </div>
                ) : null}
                <div className="flex flex-col gap-2">
                  {group.suggestionIds
                    .map((id) => byId.get(id))
                    .filter((entry): entry is DocV2SuggestionEntry => entry !== undefined)
                    .map(renderCard)}
                </div>
              </section>
            ))}
          </div>
        </aside>
      ) : null}
    </>
  );
});
