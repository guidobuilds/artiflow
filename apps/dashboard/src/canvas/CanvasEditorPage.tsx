import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { EditingCanvas } from "./canvas-editing.tsx";
import { queryKeys } from "../query/keys.ts";
import { retainedWriter } from "./canvas-retention.ts";
import { getScene, type SceneDraft } from "./scene-api.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";

export { ReadingCanvas } from "./canvas-reading.tsx";

export default function CanvasEditorPage({ artifactId }: { artifactId: string }) {
  const scene = useQuery({
    queryKey: queryKeys.artifact.scene(artifactId),
    queryFn: () => getScene(artifactId),
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
  });
  const [opened, setOpened] = useState<SceneDraft | null>(() => retainedDraftOf(artifactId));
  useEffect(() => {
    if (opened !== null || scene.data?.ok !== true) return;
    setOpened(scene.data.value);
  }, [opened, scene.data]);
  const answer = useMemo<SceneRefetchAnswer>(() => {
    if (scene.data === undefined) return { kind: "pending" };
    return scene.data.ok ? { kind: "scene", draft: scene.data.value } : { kind: "failed", code: scene.data.code };
  }, [scene.data]);
  const retryRemote = useCallback(() => {
    void scene.refetch();
  }, [scene]);
  const failed = scene.data !== undefined && !scene.data.ok ? scene.data : null;
  const error =
    failed === null
      ? ""
      : failed.code === "wrong_kind"
        ? "This artifact is not a canvas, so it has no canvas editor."
        : failed.code === "forbidden"
          ? "Read-only: this canvas is not available for editing."
          : "Could not load this canvas.";
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        {opened !== null ? (
          <EditingCanvas key={artifactId} access="edit" initial={opened} answer={answer} retryRemote={retryRemote} />
        ) : (
          <section className="p-7" aria-busy={failed === null}>
            <TextLink href="/library">Back to library</TextLink>
            <p role={error ? "alert" : "status"} className="mt-6">
              {error || "Loading canvas…"}
            </p>
            {error ? (
              <button type="button" className="canvas-topbar-share" onClick={retryRemote}>
                Retry
              </button>
            ) : null}
            {error ? <TextLink href={`/artifact/${encodeURIComponent(artifactId)}`}>Open viewer</TextLink> : null}
          </section>
        )}
      </div>
    </TooltipProvider>
  );
}

const retainedDraftOf = (artifactId: string): SceneDraft | null => {
  const writer = retainedWriter(artifactId);
  if (writer === null) return null;
  return {
    artifactId,
    seq: writer.state.seq,
    publishedSeq: writer.state.publishedSeq,
    revisionId: writer.state.revisionId,
    scene: writer.state.scene,
  };
};
