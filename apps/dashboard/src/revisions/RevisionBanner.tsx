export type RevisionBannerRestore = { onRestore: () => void; restoring: boolean };

export function RevisionBanner({
  label,
  detail = null,
  currentHref,
  onBack,
  compareHref = null,
  restore = null,
  alert = false,
}: {
  label: string;
  detail?: string | null;
  currentHref: string;
  onBack: () => void;
  compareHref?: string | null;
  restore?: RevisionBannerRestore | null;
  alert?: boolean;
}) {
  return (
    <p className="canvas-revision-banner" role={alert ? "alert" : "status"}>
      {label}
      {detail === null ? null : <span className="canvas-revision-detail">{detail}</span>}
      <a
        href={currentHref}
        onClick={(event) => {
          event.preventDefault();
          onBack();
        }}
      >
        Back to current
      </a>
      {compareHref === null ? null : <a href={compareHref}>Compare</a>}
      {restore === null ? null : (
        <button type="button" onClick={restore.onRestore} disabled={restore.restoring}>
          {restore.restoring ? "Restoring…" : "Restore"}
        </button>
      )}
    </p>
  );
}
