import { isRedirect, redirect } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";

import { canvasOpeningOf } from "../canvas/canvas-opening.ts";
import { getPublishedScene, getScene } from "../canvas/scene-api.ts";
import { deckFrameFallsBack, deckSlideOf } from "../deck/deck-slides.ts";
import { getDocument } from "../lib/editor-api.ts";
import { queryKeys } from "../query/keys.ts";
import { sessionQueryOptions } from "../query/session.ts";
import { canvasSearch, deckSearch, parseDeckSearch, presentMigrationOf } from "../lib/route-search.ts";

export const offlineNow = (): boolean =>
  typeof navigator !== "undefined" && (navigator as Navigator & { onLine?: boolean }).onLine === false;

export async function bestEffort(run: () => Promise<void>, offline: () => boolean = offlineNow): Promise<void> {
  if (offline()) return;
  try {
    await run();
  } catch (error) {
    if (isRedirect(error)) throw error;
  }
}

async function hasSession(context: { queryClient: QueryClient }): Promise<boolean> {
  try {
    return (
      (await context.queryClient.ensureQueryData({ ...sessionQueryOptions, networkMode: "always", retry: false })) !==
      null
    );
  } catch {
    return false;
  }
}

export async function prefetchDocument({
  context,
  params,
}: {
  context: { queryClient: QueryClient };
  params: { artifactId: string };
}): Promise<void> {
  await bestEffort(async () => {
    if (!(await hasSession(context))) return;
    await context.queryClient.prefetchQuery({
      queryKey: queryKeys.artifact.document(params.artifactId),
      queryFn: () => getDocument(params.artifactId),
      networkMode: "always",
      retry: false,
    });
  });
}

export async function prefetchDeck({
  context,
  params,
  location,
}: {
  context: { queryClient: QueryClient };
  params: { artifactId: string };
  location: { search: Record<string, unknown> };
}): Promise<void> {
  await bestEffort(async () => {
    if (!(await hasSession(context))) return;
    const search = parseDeckSearch(location.search);
    const revision = search.revision ?? null;
    const published = await context.queryClient.fetchQuery({
      queryKey: queryKeys.artifact.published(params.artifactId, revision),
      queryFn: () => getPublishedScene(params.artifactId, revision),
      networkMode: "always",
      retry: false,
    });
    if (!published.ok) return;
    const frame = search.frame ?? null;
    const slides = published.value.scene.frames;
    if (!deckFrameFallsBack(slides, frame)) return;
    const slide = deckSlideOf(slides, frame);
    if (slide === null) return;
    throw redirect({
      to: "/deck/$artifactId",
      params,
      search: deckSearch({ frame: slide.id, revision: search.revision ?? null, compare: search.compare ?? null }),
      replace: true,
      resetScroll: false,
    });
  });
}

export async function prefetchScene({
  context,
  location,
  params,
}: {
  context: { queryClient: QueryClient };
  location: { searchStr: string };
  params: { artifactId: string };
}): Promise<void> {
  await bestEffort(async () => {
    if (!(await hasSession(context))) return;
    const migrated = presentMigrationOf(Object.fromEntries(new URLSearchParams(location.searchStr)));
    if (migrated !== null) {
      throw redirect({
        to: "/canvas/$artifactId",
        params,
        search: canvasSearch(migrated),
        replace: true,
        resetScroll: false,
      });
    }
    const published = await context.queryClient.fetchQuery({
      queryKey: queryKeys.artifact.published(params.artifactId),
      queryFn: () => getPublishedScene(params.artifactId),
      networkMode: "always",
      retry: false,
    });
    if (canvasOpeningOf(published).kind !== "edit") return;
    void context.queryClient.prefetchQuery({
      queryKey: queryKeys.artifact.scene(params.artifactId),
      queryFn: () => getScene(params.artifactId),
      networkMode: "always",
      retry: false,
    });
  });
}
