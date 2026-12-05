import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { listRevisions, restoreRevision } from "@/auth-client.ts";
import { getArtifactDetail } from "../editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import { compareHref } from "./compare-href.ts";
import {
  compareRevisionsAllowed,
  restoreRevisionAllowed,
  UNKNOWN_REVISION_NOTICE,
  viewingRevisionLabel,
} from "./revision-access.ts";

export function RevisionChrome({
  artifactId,
  pinnedId,
  currentHref,
  onOpen,
}: {
  artifactId: string;
  pinnedId: string | null;
  currentHref: string;
  onOpen: (revisionId: string | null) => void;
}) {
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const history = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
  });
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const rows = history.data?.ok === true ? history.data.value : [];
  const currentId = detail.data?.ok === true ? (detail.data.value.revision?.id ?? null) : null;
  const canEdit = detail.data?.ok === true && detail.data.value.canEdit === true;
  const canCompare = compareRevisionsAllowed(detail.data?.ok === true ? detail.data.value.kind : undefined);
  const pinned = pinnedId === null ? null : (rows.find((row) => row.id === pinnedId) ?? null);
  const unknown = pinnedId !== null && history.data?.ok === true && pinned === null;
  const allowRestore = restoreRevisionAllowed({
    canEdit,
    viewingId: pinned?.id ?? null,
    currentId,
  });
  if (rows.length === 0 && pinnedId === null) return null;
  const selected = pinnedId ?? currentId ?? "";
  const open = (revisionId: string | null) => {
    setError(null);
    onOpen(revisionId);
  };
  const restore = () => {
    if (pinned === null || currentId === null || restoring) return;
    setRestoring(true);
    setError(null);
    void restoreRevision(artifactId, pinned.id, currentId).then(async (result) => {
      setRestoring(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await client.invalidateQueries({ queryKey: queryKeys.artifact.byId(artifactId) });
      open(null);
    });
  };
  return (
    <div className="canvas-revision-bar">
      {rows.length === 0 ? null : (
        <label className="canvas-revision-select">
          <span>Revisions</span>
          <select
            aria-label="Revisions"
            value={selected}
            onChange={(event) => {
              const id = event.target.value;
              open(id === "" || id === currentId ? null : id);
            }}
          >
            {pinnedId !== null && pinned === null ? <option value={pinnedId}>Unknown revision</option> : null}
            {currentId !== null && !rows.some((row) => row.id === currentId) ? (
              <option value={currentId}>Current</option>
            ) : null}
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {`Version ${row.number} · ${row.createdLabel}${row.id === currentId ? " · current" : ""}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {pinned === null ? null : (
        <p className="canvas-revision-banner" role="status">
          {viewingRevisionLabel(pinned.number)}
          <a
            href={currentHref}
            onClick={(event) => {
              event.preventDefault();
              open(null);
            }}
          >
            Back to current
          </a>
          {canCompare && currentId !== null && pinned.id !== currentId ? (
            <a href={compareHref({ artifactId, from: pinned.id, to: currentId })}>Compare</a>
          ) : null}
          {allowRestore ? (
            <button type="button" onClick={restore} disabled={restoring}>
              {restoring ? "Restoring…" : "Restore"}
            </button>
          ) : null}
        </p>
      )}
      {unknown ? (
        <p className="canvas-revision-banner" role="alert">
          {UNKNOWN_REVISION_NOTICE}
          <a
            href={currentHref}
            onClick={(event) => {
              event.preventDefault();
              open(null);
            }}
          >
            Back to current
          </a>
        </p>
      ) : null}
      {error === null ? null : (
        <p className="canvas-revision-banner" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
