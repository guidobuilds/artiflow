export function sceneHandoffOf(here: "canvas" | "deck", kind: string, artifactId: string): string | null {
  const id = encodeURIComponent(artifactId);
  if (here === "canvas" && kind === "deck") return `/deck/${id}`;
  if (here === "deck" && kind === "canvas") return `/canvas/${id}`;
  return null;
}
