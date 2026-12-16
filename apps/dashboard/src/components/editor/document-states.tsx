export function DocumentEmptyPlaceholder() {
  return (
    <div aria-hidden="true" className="doc-empty-placeholder">
      <h1>Untitled</h1>
      <p>Start writing, or ask your agent.</p>
    </div>
  );
}

export function DocumentEmptyReadOnly() {
  return (
    <div className="document-empty">
      <h2>Nothing here yet</h2>
      <p>It shows up here as soon as someone adds it.</p>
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
          <div className="doc-skeleton mt-[18px] h-[38px] w-[60%] rounded-[6px] bg-surface-3" />
          <div className="doc-skeleton mt-[18px] h-3.5 w-[95%] rounded-[6px] bg-surface-3" />
          <div className="doc-skeleton mt-[18px] h-3.5 w-[88%] rounded-[6px] bg-surface-3" />
          <div className="doc-skeleton mt-[18px] h-3.5 w-[46%] rounded-[6px] bg-surface-3" />
          <div className="doc-skeleton mt-[44px] h-3.5 w-[91%] rounded-[6px] bg-surface-3" />
          <div className="doc-skeleton mt-[18px] h-3.5 w-[72%] rounded-[6px] bg-surface-3" />
        </div>
      </div>
    </section>
  );
}
