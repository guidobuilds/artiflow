import { useEffect, useRef, useState } from "react";
import type { Scene } from "@artiflow/domain/scene";
import { saveScene, type SceneDraft } from "../scene-api.ts";
import { SceneAutosave, type SceneSaveState } from "../scene-autosave.ts";

const sceneSaver = (artifactId: string) => (scene: Scene, expectedSeq: number, requestId: string) =>
  saveScene(artifactId, scene, expectedSeq, requestId);

export function useSceneSession({ initial }: { initial: SceneDraft }) {
  const session = useRef<SceneAutosave | null>(null);
  const [state, setState] = useState<SceneSaveState>(() => ({
    revisionId: initial.revisionId,
    seq: initial.seq,
    headSeq: initial.seq,
    publishedSeq: initial.publishedSeq,
    scene: initial.scene,
    status: "saved",
    dirty: false,
    publish: initial.seq > initial.publishedSeq ? "pending" : "published",
    publishFailure: null,
  }));
  useEffect(() => {
    const controller = new SceneAutosave(initial, sceneSaver(initial.artifactId), setState, () => {});
    session.current = controller;
    setState(controller.state);
    return () => {
      controller.dispose();
      session.current = null;
    };
  }, [initial]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!session.current?.state.dirty && session.current?.state.status !== "restoring") return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  return { session, state };
}
