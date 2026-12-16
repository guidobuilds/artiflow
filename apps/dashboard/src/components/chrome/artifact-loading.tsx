const BLOCKS = [
  "mt-[18px] h-[38px] w-[60%] rounded-[6px] bg-surface-3",
  "mt-[18px] h-3.5 w-[95%] rounded-[6px] bg-surface-3",
  "mt-[18px] h-3.5 w-[88%] rounded-[6px] bg-surface-3",
  "mt-[18px] h-3.5 w-[46%] rounded-[6px] bg-surface-3",
  "mt-[44px] h-3.5 w-[91%] rounded-[6px] bg-surface-3",
  "mt-[18px] h-3.5 w-[72%] rounded-[6px] bg-surface-3",
];

export function ArtifactLoadingBlocks() {
  return (
    <>
      {BLOCKS.map((block) => (
        <div key={block} className={`doc-skeleton ${block}`} />
      ))}
    </>
  );
}
