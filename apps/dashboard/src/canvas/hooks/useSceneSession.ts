import { useEffect, useRef, useState } from "react";
import type { Scene } from "@artiflow/domain/scene";
import { saveScene, type SceneDraft } from "../scene-api.ts";
import { SceneAutosave, type SceneSaveState } from "../scene-autosave.ts";
import { installUnloadWarning, retainWriter, retainedWriter } from "../canvas-retention.ts";
import { interiorChannel } from "../interior-retention.ts";

const sceneSaver = (artifactId: string) => (scene: Scene, expectedSeq: number, requestId: string) =>
  saveScene(artifactId, scene, expectedSeq, requestId);

const savedStateOf = (initial: SceneDraft): SceneSaveState => ({
  revisionId: initial.revisionId,
  seq: initial.seq,
  headSeq: initial.seq,
  publishedSeq: initial.publishedSeq,
  scene: initial.scene,
  status: "saved",
  dirty: false,
  publish: initial.seq > initial.publishedSeq ? "pending" : "published",
  publishFailure: null,
});

export function useSceneSession({ initial }: { initial: SceneDraft }) {
  const session = useRef<SceneAutosave | null>(null);
  const [state, setState] = useState<SceneSaveState>(
    () => retainedWriter(initial.artifactId)?.state ?? savedStateOf(initial),
  );
  useEffect(() => {
    const writer =
      retainedWriter(initial.artifactId) ??
      new SceneAutosave(initial, sceneSaver(initial.artifactId), setState, () => {});
    retainWriter(initial.artifactId, writer);
    interiorChannel(initial.artifactId);
    writer.reattach(setState, () => {});
    session.current = writer;
    setState(writer.state);
    if (typeof window !== "undefined") installUnloadWarning(window);
    return () => {
      writer.park();
      session.current = null;
    };
  }, [initial]);
  return { session, state };
}
