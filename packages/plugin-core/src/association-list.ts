export interface Association {
  artifactId: string;
  title?: string;
  kind?: string;
  revision?: string;
  at: string;
  action: "created" | "updated";
}

export interface AssociationEvent {
  sessionID: string;
  artifactId: string;
  title?: string;
  kind?: string;
  action: Association["action"];
}

export function reduceAssociations(previous: readonly Association[], entry: Association): Association[] {
  const existing = previous.find((item) => item.artifactId === entry.artifactId);
  const next = { ...existing, ...entry };
  return [next, ...previous.filter((item) => item.artifactId !== entry.artifactId)].slice(0, 20);
}
