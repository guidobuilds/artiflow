import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { TextLink } from "@/components/ui/text-link.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { getArtifactDetail } from "../editor-api.ts";
import { sceneHandoffOf } from "./scene-surface.ts";
import { queryKeys } from "../query/keys.ts";
import type { CanvasFocusRoute } from "./canvas-focus.ts";
import { EditingCanvas } from "./canvas-editing.tsx";
import { nextCanvasOpening, type CanvasOpening } from "./canvas-opening.ts";
import { ReadingCanvas } from "./canvas-reading.tsx";
import { retainedWriter } from "./canvas-retention.ts";
import { getPublishedScene, getScene, type PublishedScene, type SceneDraft } from "./scene-api.ts";
import type { SceneRefetchAnswer } from "./scene-reconcile.ts";

export { ReadingCanvas } from "./canvas-reading.tsx";

export default function CanvasEditorPage({
  artifactId,
  present = null,
  focus = null,
}: {
  artifactId: string;
  present?: string | null;
  focus?: CanvasFocusRoute | null;
}) {
  return <OpenedCanvas key={artifactId} artifactId={artifactId} present={present} focus={focus} />;
}

const decidedOpening = (opening: CanvasOpening | null): boolean =>
  opening !== null && (opening.kind === "edit" || opening.kind === "read");

function OpenedCanvas({
  artifactId,
  present,
  focus,
}: {
  artifactId: string;
  present: string | null;
  focus: CanvasFocusRoute | null;
}) {
  const navigate = useNavigate();
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const kind = detail.data?.ok ? (detail.data.value.kind ?? "") : null;
  const handoff = kind === null ? null : sceneHandoffOf("canvas", kind, artifactId);
  useEffect(() => {
    if (handoff === null) return;
    void navigate({
      to: "/deck/$artifactId",
      params: { artifactId },
      search: {},
      replace: true,
      resetScroll: false,
    });
  }, [artifactId, handoff, navigate]);
  const decided = useRef<CanvasOpening | null>(null);
  const editorDecided = decided.current?.kind === "edit";
  const published = useQuery({
    queryKey: queryKeys.artifact.published(artifactId),
    queryFn: () => getPublishedScene(artifactId),
    refetchOnReconnect: !editorDecided,
    refetchOnWindowFocus: !editorDecided,
  });
  const retryPublished = useCallback(() => {
    void published.refetch();
  }, [published]);
  const opening = published.data === undefined ? decided.current : nextCanvasOpening(decided.current, published.data);
  if (decidedOpening(opening)) decided.current = opening;
  if (detail.data === undefined || opening === null) return <CanvasNotice text="Loading canvas…" busy />;
  if (handoff !== null) return <CanvasNotice text="Opening deck…" busy />;
  if (opening.kind === "edit")
    return <DraftCanvas key={artifactId} artifactId={artifactId} present={present} focus={focus} />;
  if (opening.kind === "read")
    return (
      <PublishedCanvas
        key={artifactId}
        artifactId={artifactId}
        published={opening.published}
        access={opening.access}
        present={present}
        focus={focus}
      />
    );
  if (opening.kind === "missing") return <CanvasNotice text="This canvas does not exist or is not shared with you." />;
  if (opening.kind === "wrong_kind")
    return <CanvasNotice text="This artifact is not a canvas, so it has no canvas editor." />;
  return <CanvasNotice text="Could not load this canvas." retry={retryPublished} />;
}

function DraftCanvas({
  artifactId,
  present,
  focus,
}: {
  artifactId: string;
  present: string | null;
  focus: CanvasFocusRoute | null;
}) {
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
  if (opened !== null) {
    return (
      <TooltipProvider>
        <div className="min-w-0 flex-1">
          <EditingCanvas
            key={artifactId}
            access="edit"
            initial={opened}
            answer={answer}
            retryRemote={retryRemote}
            present={present}
            focus={focus}
          />
        </div>
      </TooltipProvider>
    );
  }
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
    <CanvasNotice
      text={error || "Loading canvas…"}
      busy={failed === null}
      {...(error === "" ? {} : { retry: retryRemote })}
    />
  );
}

function PublishedCanvas({
  artifactId,
  published,
  access,
  present,
  focus,
}: {
  artifactId: string;
  published: PublishedScene;
  access: "comment" | "view";
  present: string | null;
  focus: CanvasFocusRoute | null;
}) {
  const detail = useQuery({
    queryKey: queryKeys.artifact.detail(artifactId),
    queryFn: () => getArtifactDetail(artifactId),
  });
  const documentTitle = (detail.data?.ok ? detail.data.value.title : null) ?? "Untitled design";
  const capabilities = detail.data?.ok === true ? (detail.data.value.capabilities ?? null) : null;
  return (
    <ReadingCanvas
      artifactId={artifactId}
      scene={published.scene}
      documentTitle={documentTitle}
      revisionNumber={published.revisionNumber}
      revisionId={published.revisionId}
      capabilities={capabilities}
      access={access}
      present={present}
      focus={focus}
    />
  );
}

function CanvasNotice({ text, busy = false, retry }: { text: string; busy?: boolean; retry?: () => void }) {
  return (
    <TooltipProvider>
      <div className="min-w-0 flex-1">
        <section className="p-7" aria-busy={busy}>
          <TextLink href="/library">Back to library</TextLink>
          <p role={busy ? "status" : "alert"} className="mt-6">
            {text}
          </p>
          {retry === undefined ? null : (
            <button type="button" className="canvas-topbar-share" onClick={retry}>
              Retry
            </button>
          )}
        </section>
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
