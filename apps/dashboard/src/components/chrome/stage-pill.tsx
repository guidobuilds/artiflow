export function StagePill({ label = "Agent is working" }: { label?: string }) {
  return (
    <div
      role="status"
      className="inline-flex items-center gap-2 rounded-[99px] border border-line-strong bg-bg-raised px-[14px] py-[7px] text-[13px] whitespace-nowrap"
    >
      <i aria-hidden="true" className="size-2 rounded-full bg-accent" />
      {label}
    </div>
  );
}
