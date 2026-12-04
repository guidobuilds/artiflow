export type DeckSlideRef = { readonly id: string };

export function deckSlideIndex(slides: readonly DeckSlideRef[], frameId: string | null): number {
  if (slides.length === 0) return -1;
  if (frameId === null || frameId === "") return 0;
  const found = slides.findIndex((slide) => slide.id === frameId);
  return found < 0 ? 0 : found;
}

export function deckSlideOf<T extends DeckSlideRef>(slides: readonly T[], frameId: string | null): T | null {
  const index = deckSlideIndex(slides, frameId);
  return index < 0 ? null : (slides[index] ?? null);
}

export function deckStepOf(slides: readonly DeckSlideRef[], frameId: string | null, delta: 1 | -1): string | null {
  const index = deckSlideIndex(slides, frameId);
  if (index < 0) return null;
  return slides[index + delta]?.id ?? null;
}

export function deckFrameFallsBack(slides: readonly DeckSlideRef[], frameId: string | null): boolean {
  if (frameId === null || frameId === "") return false;
  if (slides.length === 0) return false;
  return !slides.some((slide) => slide.id === frameId);
}
