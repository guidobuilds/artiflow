export type ArtifactEmptyProps = {
  title?: string;
  text?: string;
};

export function ArtifactEmpty({
  title = "Nothing here yet",
  text = "It shows up here as soon as someone adds it.",
}: ArtifactEmptyProps) {
  return (
    <div className="artifact-empty">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}
