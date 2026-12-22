import { ArtifactLoadingBlocks } from "@/components/chrome/artifact-loading.tsx";

export function DocumentEmptyPlaceholder() {
  return (
    <div aria-hidden="true" className="doc-empty-placeholder">
      <h1>Untitled</h1>
      <p>Start writing, or ask your agent.</p>
    </div>
  );
}

export function DocumentLoadingColumn() {
  return (
    <section aria-busy="true" className="document-editor">
      <p role="status" className="sr-only">
        Loading document…
      </p>
      <div className="editor-workspace">
        <div className="editor-canvas">
          <ArtifactLoadingBlocks />
        </div>
      </div>
    </section>
  );
}
