export const compareHref = (input: { artifactId: string; from: string; to: string }): string => {
  const query = new URLSearchParams({ from: input.from, to: input.to });
  return `/artifact/${encodeURIComponent(input.artifactId)}/compare?${query.toString()}`;
};
