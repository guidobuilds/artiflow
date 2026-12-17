export function PanelSkeletonCard() {
  return (
    <div
      aria-hidden="true"
      data-comment-skeleton=""
      className="mt-2 h-[86px] rounded-[10px] border border-line bg-surface-2"
    />
  );
}

export function PanelSkeletonCards() {
  return (
    <div>
      <PanelSkeletonCard />
      <PanelSkeletonCard />
    </div>
  );
}
